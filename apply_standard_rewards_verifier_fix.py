from pathlib import Path

target = Path(r"C:\Users\Sabir\Documents\GitHub\fitness-arena-m1-pose-engine\supabase\verification\standard_rewards_verify.sql")
if not target.is_file():
    raise SystemExit(f"STOP: SQL verifier not found: {target}")

text = target.read_text(encoding="utf-8")

guard_anchor = """INSERT INTO auth.users (id) VALUES
  ('00000000-0000-4000-8000-0000000c0a01'),  -- A
  ('00000000-0000-4000-8000-0000000c0b01');  -- B"""

guard = """-- Fail closed: the fixed fixture ids must not already exist. A real user with the same id would be modified.
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users
             WHERE id IN ('00000000-0000-4000-8000-0000000c0a01', '00000000-0000-4000-8000-0000000c0b01')) THEN
    RAISE EXCEPTION 'fixture id collision: refusing to run on a database that already has these users';
  END IF;
END
$guard$;

""" + guard_anchor

old_r308b = """  PERFORM pg_temp.check_('R3.08b', public.backfill_standard_rewards(a) = 0 AND public.backfill_standard_rewards() = 0 AND pg_temp.xp(a) = v_xp1,
    'running backfill again rewards nothing (idempotent)');"""
new_r308b = """  PERFORM pg_temp.check_('R3.08b', public.backfill_standard_rewards(a) = 0 AND pg_temp.rewards(a) = n0 + 1 AND pg_temp.xp(a) = v_xp1 AND pg_temp.xp_ok(a),
    'second backfill for the fixture user rewards nothing (idempotent); its XP and reward count are unchanged');"""

old_r703g = """  ok := false; BEGIN PERFORM public.backfill_standard_rewards(); EXCEPTION WHEN insufficient_privilege THEN ok := true; END;"""
new_r703g = """  ok := NOT has_function_privilege('authenticated', 'public.backfill_standard_rewards(uuid)', 'EXECUTE');"""

checks = [
    ("fixture insertion anchor", guard_anchor, 1),
    ("R3.08b original assertion", old_r308b, 1),
    ("R7.03g original privilege test", old_r703g, 1),
]
for label, needle, expected in checks:
    count = text.count(needle)
    if count != expected:
        raise SystemExit(f"STOP: expected {expected} occurrence of {label}, found {count}. No changes made.")

if "DO $guard$" in text:
    raise SystemExit("STOP: collision guard already exists. No changes made.")

updated = text.replace(guard_anchor, guard, 1)
updated = updated.replace(old_r308b, new_r308b, 1)
updated = updated.replace(old_r703g, new_r703g, 1)

if updated.count("public.backfill_standard_rewards()") != 0:
    raise SystemExit("STOP: an unscoped backfill call remains. No changes made.")
if not updated.rstrip().endswith("ROLLBACK;"):
    raise SystemExit("STOP: final ROLLBACK is missing. No changes made.")

backup = target.with_suffix(target.suffix + ".before-verifier-fix.bak")
if backup.exists():
    raise SystemExit(f"STOP: backup already exists: {backup}. No changes made.")

backup.write_text(text, encoding="utf-8", newline="")
target.write_text(updated, encoding="utf-8", newline="")

print("SUCCESS: verifier updated.")
print(f"Backup: {backup}")
print(f"Updated: {target}")
print("Checks: collision guard added; R3.08b scoped to fixture A; R7.03g uses privilege check.")
print("Check: no unscoped backfill_standard_rewards() call remains.")
print("Check: final ROLLBACK; remains.")
print("No database was contacted or changed.")
