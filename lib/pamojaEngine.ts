// A deterministic replay of how PAMOJA's reservation service behaves. Pure functions, no randomness, no network.
// Every step follows the real implementation in georgengugi-04/pamoja (src/modules/reservations/reservation.service.ts
// and docs/TECHNICAL-NOTE.md). "naive" replaces the guard with a read-then-write variant to show what the guard prevents.

export type ScenarioId = "last-units" | "duplicate" | "release-vs-expiry";
export type Mode = "guarded" | "naive";
export type LaneState = "idle" | "running" | "waiting" | "committed" | "rejected" | "replayed" | "rolledback" | "skipped";
export type Reservation = { id: string; owner: string; qty: number; status: "ACTIVE" | "RELEASED" | "EXPIRED" };
export type Frame = {
  caption: string;
  detail: string;
  sql?: string;
  available: number;
  total: number;
  locked: boolean;
  lanes: [LaneState, LaneState];
  reservations: Reservation[];
  newEvents: string[];
  verdict?: { ok: boolean; title: string; text: string };
};
export type Scenario = {
  id: ScenarioId;
  title: string;
  question: string;
  lanes: [string, string];
  frames: Record<Mode, Frame[]>;
};

const UPDATE_GUARD = "UPDATE listings\n   SET available_stock = available_stock - $1\n WHERE id = $2 AND available_stock >= $1\nRETURNING available_stock;";

const lastUnits: Scenario = (() => {
  const T = 2;
  const A: Reservation = { id: "res-A", owner: "Buyer A", qty: 2, status: "ACTIVE" };
  const B: Reservation = { id: "res-B", owner: "Buyer B", qty: 2, status: "ACTIVE" };
  const base = { total: T };
  const guarded: Frame[] = [
    { ...base, caption: "Listing PART-001 has 2 units. Two buyers each want both.", detail: "total_stock = 2, available_stock = 2. No reservations yet.", available: 2, locked: false, lanes: ["idle", "idle"], reservations: [], newEvents: [] },
    { ...base, caption: "Both requests arrive at the same moment.", detail: "Each one opens its own transaction (BEGIN) with a different idempotency key. Neither key has been used, so the idempotency lookup finds nothing.", available: 2, locked: false, lanes: ["running", "running"], reservations: [], newEvents: [] },
    { ...base, caption: "A's conditional UPDATE runs first and takes the row lock.", detail: "The check (is there enough?) and the decrement are one statement. Matching row found, stock goes 2 → 0 inside A's transaction, and A now holds the row lock.", sql: UPDATE_GUARD, available: 0, locked: true, lanes: ["running", "running"], reservations: [], newEvents: [] },
    { ...base, caption: "B runs the same statement and is made to wait.", detail: "An UPDATE on a row that another transaction has locked waits until that transaction commits or rolls back. B is not reading stale data; it is simply queued.", available: 0, locked: true, lanes: ["running", "waiting"], reservations: [], newEvents: [] },
    { ...base, caption: "A inserts its reservation and commits.", detail: "Reservation row (ACTIVE) and the RESERVATION_REQUESTED and RESERVATION_CREATED events are written in the same transaction as the decrement. Response: 201.", available: 0, locked: false, lanes: ["committed", "waiting"], reservations: [A], newEvents: ["RESERVATION_REQUESTED A", "RESERVATION_CREATED A"] },
    { ...base, caption: "B wakes up and its WHERE clause is checked again, against 0.", detail: "Under READ COMMITTED, PostgreSQL re-evaluates the condition on the newly committed row version: available_stock >= 2 is now false, so no row matches. B rolls back and gets 409 INSUFFICIENT_STOCK. The rejection is recorded afterwards in a separate audit transaction that never touches stock.", sql: "-- 0 rows returned\n-- available_stock (0) >= 2  → false", available: 0, locked: false, lanes: ["committed", "rejected"], reservations: [A], newEvents: ["RESERVATION_REQUESTED B", "RESERVATION_REJECTED B (INSUFFICIENT_STOCK)"] },
    { ...base, caption: "Outcome: one winner, no oversell.", detail: "total_stock (2) = available_stock (0) + active reservations (2). The database CHECK constraints (available ≥ 0, available ≤ total) would also have refused any write that broke this.", available: 0, locked: false, lanes: ["committed", "rejected"], reservations: [A], newEvents: [], verdict: { ok: true, title: "Correct: 1 reservation, stock 0", text: "Exactly one request succeeded. This is what PAMOJA's concurrency tests assert, against a real PostgreSQL database." } },
  ];
  const naive: Frame[] = [
    guarded[0],
    guarded[1],
    { ...base, caption: "Both read the stock before either writes.", detail: "A reads available_stock = 2. B reads available_stock = 2. Each sees enough, because neither write has happened yet. There is no lock, so there is nothing to make B wait.", sql: "SELECT available_stock FROM listings WHERE id = $1;\n-- A → 2   B → 2", available: 2, locked: false, lanes: ["running", "running"], reservations: [], newEvents: [] },
    { ...base, caption: "A writes its result.", detail: "A computes 2 − 2 and writes 0, then inserts its reservation.", sql: "UPDATE listings SET available_stock = 0 WHERE id = $1;", available: 0, locked: false, lanes: ["committed", "running"], reservations: [A], newEvents: ["RESERVATION_CREATED A"] },
    { ...base, caption: "B writes too, from its stale read.", detail: "B also computes 2 − 2 and writes 0. Its decision was made on a value that was already out of date.", sql: "UPDATE listings SET available_stock = 0 WHERE id = $1;", available: 0, locked: false, lanes: ["committed", "committed"], reservations: [A, B], newEvents: ["RESERVATION_CREATED B"] },
    { ...base, caption: "Outcome: 4 units promised from a stock of 2.", detail: "total_stock (2) ≠ available (0) + active reservations (4). Stock says zero, but two buyers each expect two units.", available: 0, locked: false, lanes: ["committed", "committed"], reservations: [A, B], newEvents: [], verdict: { ok: false, title: "Oversold: 4 units reserved, 2 exist", text: "This is the read-then-write pattern. PAMOJA's technical note records that swapping its guard for this version made all five concurrency tests fail." } },
  ];
  return { id: "last-units" as const, title: "Last two units", question: "Two customers reserve the same stock at once.", lanes: ["Buyer A", "Buyer B"], frames: { guarded, naive } };
})();

const duplicate: Scenario = (() => {
  const T = 5;
  const R1: Reservation = { id: "res-1", owner: "Key K", qty: 2, status: "ACTIVE" };
  const R2: Reservation = { id: "res-2", owner: "Key K (duplicate)", qty: 2, status: "ACTIVE" };
  const base = { total: T };
  const guarded: Frame[] = [
    { ...base, caption: "A buyer double-taps. The same request, with the same idempotency key, is sent twice.", detail: "Listing has 5 units; the request is for 2 with key K.", available: 5, locked: false, lanes: ["idle", "idle"], reservations: [], newEvents: [] },
    { ...base, caption: "Both pass the idempotency lookup.", detail: "Neither transaction can see the other's uncommitted work, so the lookup finds no reservation for key K in either one.", available: 5, locked: false, lanes: ["running", "running"], reservations: [], newEvents: [] },
    { ...base, caption: "Request 1 takes the row lock and decrements.", detail: "5 → 3 inside request 1's transaction. Request 2 reaches the same UPDATE and waits.", sql: UPDATE_GUARD, available: 3, locked: true, lanes: ["running", "waiting"], reservations: [], newEvents: [] },
    { ...base, caption: "Request 1 inserts its reservation and commits.", detail: "The reservation row carries key K, which is protected by a UNIQUE constraint.", available: 3, locked: false, lanes: ["committed", "waiting"], reservations: [R1], newEvents: ["RESERVATION_REQUESTED", "RESERVATION_CREATED"] },
    { ...base, caption: "Request 2 decrements, then its INSERT hits the unique constraint.", detail: "It gets past the stock check (3 ≥ 2) and takes 2 more, but inserting key K again raises SQLSTATE 23505 (reservations_idempotency_key_key). The database is the final authority here, not application code.", sql: "INSERT INTO reservations (..., idempotency_key, ...)\n-- ERROR 23505: duplicate key value violates\n--   unique constraint \"reservations_idempotency_key_key\"", available: 1, locked: true, lanes: ["committed", "running"], reservations: [R1], newEvents: [] },
    { ...base, caption: "Request 2 rolls back, which undoes its own decrement.", detail: "The 2 extra units it took go straight back. The service then re-reads the committed reservation by key and returns it as a replay: HTTP 200, replayed: true. An IDEMPOTENT_REPLAY event is recorded.", available: 3, locked: false, lanes: ["committed", "replayed"], reservations: [R1], newEvents: ["IDEMPOTENT_REPLAY"] },
    { ...base, caption: "Outcome: stock deducted exactly once.", detail: "One reservation, available_stock = 3, and both callers received the same reservation id.", available: 3, locked: false, lanes: ["committed", "replayed"], reservations: [R1], newEvents: [], verdict: { ok: true, title: "Correct: 1 reservation, 2 units taken", text: "The retry is safe. This is covered by PAMOJA's tests with 10 and 6 identical concurrent requests." } },
  ];
  const naive: Frame[] = [
    guarded[0],
    guarded[1],
    { ...base, caption: "Without a unique key, nothing says these are the same request.", detail: "Both pass the application-level lookup and both decrement. The second waits on the row lock, then continues.", available: 3, locked: true, lanes: ["running", "waiting"], reservations: [], newEvents: [] },
    { ...base, caption: "Both reservations are inserted.", detail: "The second INSERT succeeds because the database has no unique constraint to refuse it.", available: 1, locked: false, lanes: ["committed", "committed"], reservations: [R1, R2], newEvents: ["RESERVATION_CREATED", "RESERVATION_CREATED"] },
    { ...base, caption: "Outcome: one purchase, charged twice in stock.", detail: "The buyer wanted 2 units and 4 are held. 2 units sit locked up by a duplicate until it expires.", available: 1, locked: false, lanes: ["committed", "committed"], reservations: [R1, R2], newEvents: [], verdict: { ok: false, title: "Duplicate: 4 units held for one request", text: "A retry became a second order. The idempotency key plus its database constraint is what prevents it." } },
  ];
  return { id: "duplicate" as const, title: "Duplicate retry", question: "A flaky connection sends the same request twice.", lanes: ["Request 1", "Request 2 (same key)"], frames: { guarded, naive } };
})();

const releaseExpiry: Scenario = (() => {
  const T = 2;
  const act: Reservation = { id: "res-1", owner: "Buyer A", qty: 2, status: "ACTIVE" };
  const rel: Reservation = { ...act, status: "RELEASED" };
  const base = { total: T };
  const guarded: Frame[] = [
    { ...base, caption: "A reservation of 2 units is past its expiry time. A release and an expiry sweep reach it together.", detail: "available_stock = 0. The reservation is ACTIVE and past due, so both the buyer's release and the sweeper want it.", available: 0, locked: false, lanes: ["idle", "idle"], reservations: [act], newEvents: [] },
    { ...base, caption: "Release locks the reservation row.", detail: "SELECT … FOR UPDATE on the reservation. It is ACTIVE, so it can proceed.", sql: "SELECT … FROM reservations r\n WHERE r.id = $1 FOR UPDATE OF r;", available: 0, locked: true, lanes: ["running", "idle"], reservations: [act], newEvents: [] },
    { ...base, caption: "The sweeper looks for due rows and skips the locked one.", detail: "The sweep claims rows with FOR UPDATE SKIP LOCKED, so a reservation being released at that instant is skipped rather than waited on or processed twice.", sql: "SELECT id, listing_id, quantity FROM reservations\n WHERE status = 'ACTIVE' AND expires_at <= NOW()\n FOR UPDATE SKIP LOCKED;\n-- 0 rows (the row is locked)", available: 0, locked: true, lanes: ["running", "skipped"], reservations: [act], newEvents: [] },
    { ...base, caption: "Release marks it RELEASED and returns the stock, then commits.", detail: "The status change is guarded by status = 'ACTIVE', and the 2 units are added back in the same transaction.", sql: "UPDATE reservations SET status='RELEASED'\n WHERE id=$1 AND status='ACTIVE';\nUPDATE listings SET available_stock = available_stock + $1;", available: 2, locked: false, lanes: ["committed", "skipped"], reservations: [rel], newEvents: ["RESERVATION_RELEASED"] },
    { ...base, caption: "Outcome: stock restored exactly once.", detail: "available_stock = 2 = total_stock. The sweep found nothing to expire. A second release would get 409 INVALID_STATE_TRANSITION.", available: 2, locked: false, lanes: ["committed", "skipped"], reservations: [rel], newEvents: [], verdict: { ok: true, title: "Correct: 2 units returned, once", text: "Covered by PAMOJA's tests: simultaneous releases, concurrent sweeps, and release racing expiry." } },
  ];
  const naive: Frame[] = [
    guarded[0],
    { ...base, caption: "Both read the reservation as ACTIVE.", detail: "With no row lock and no status guard, each process sees an ACTIVE reservation and decides to return its stock.", available: 0, locked: false, lanes: ["running", "running"], reservations: [act], newEvents: [] },
    { ...base, caption: "Both add the 2 units back.", detail: "Two processes each did the right thing on their own, and together returned 4 units for a reservation of 2.", available: 4, locked: false, lanes: ["committed", "committed"], reservations: [rel], newEvents: ["RESERVATION_RELEASED", "RESERVATION_EXPIRED"] },
    { ...base, caption: "Outcome: more stock than exists.", detail: "available_stock (4) is greater than total_stock (2). In PAMOJA the CHECK (available ≤ total) would reject this write, a second safety net behind the status guard.", available: 4, locked: false, lanes: ["committed", "committed"], reservations: [rel], newEvents: [], verdict: { ok: false, title: "Stock restored twice", text: "Without the row lock and status guard, a release and an expiry can both return the same units." } },
  ];
  return { id: "release-vs-expiry" as const, title: "Release meets expiry", question: "A buyer releases at the instant the sweeper expires it.", lanes: ["Release", "Expiry sweep"], frames: { guarded, naive } };
})();

export const scenarios: Scenario[] = [lastUnits, duplicate, releaseExpiry];
