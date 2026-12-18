import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = read("supabase/migrations/202612150014_payments_ledger.sql");
const dataActions = read("app/actions/data.ts");
const bot = read("lib/telegram-bot.ts");
const page = read("app/dashboard/[section]/page.tsx");
const panel = read("components/ledger-panel.tsx");
const messages = read("lib/i18n/messages.ts");

test("migration 014 is additive and never destroys existing data", () => {
  assert.match(migration, /create table if not exists public\.ledger_entries/);
  assert.match(migration, /add column if not exists/);
  for (const forbidden of [/drop\s+table/i, /truncate/i, /delete\s+from/i, /drop\s+column/i]) {
    assert.doesNotMatch(migration, forbidden);
  }
  assert.match(migration, /on conflict \(workspace_id, idempotency_key\) do nothing/);
});

test("ledger has RLS, idempotent triggers and tutor-checked RPCs", () => {
  assert.match(migration, /alter table public\.ledger_entries enable row level security/);
  assert.match(migration, /is_workspace_tutor\(workspace_id\) or public\.is_student_for\(student_id\)/);
  assert.match(migration, /ledger_review_confirmation_internal\(\s*target_confirmation uuid, decision text, actor uuid/);
  assert.match(migration, /for update/);
  assert.match(migration, /if conf\.status <> 'pending' then/);
  assert.match(migration, /server_refund_payment[\s\S]*is_workspace_tutor/);
  assert.match(migration, /server_add_ledger_adjustment[\s\S]*is_workspace_tutor/);
  assert.match(migration, /revoke update, delete on public\.payment_confirmations from authenticated/);
});

test("private receipts bucket restricts access to owner, tutor or parent", () => {
  assert.match(migration, /'payment-receipts', 'payment-receipts', false/);
  assert.match(migration, /Students upload their payment receipts[\s\S]*s\.auth_user_id = auth\.uid\(\)/);
  assert.match(migration, /Tutors and students read payment receipts[\s\S]*is_workspace_tutor\(s\.workspace_id\)/);
});

test("payment actions upload receipts, notify Telegram and expose refund/adjustment", () => {
  assert.match(dataActions, /payment-receipts/);
  assert.match(dataActions, /\.upload\(/);
  assert.match(dataActions, /pay:confirm:/);
  assert.match(dataActions, /pay:reject:/);
  assert.match(dataActions, /export async function refundPaymentAction/);
  assert.match(dataActions, /export async function addLedgerAdjustmentAction/);
  assert.match(dataActions, /requireTutor\(current\.role\)/);
});

test("Telegram callback validates workspace, idempotency and calls secured RPC", () => {
  assert.match(bot, /query\.data\.startsWith\("pay:"\)/);
  assert.match(bot, /server_review_payment_confirmation/);
  assert.match(bot, /eq\("workspace_id", payLink\.workspace_id\)/);
  assert.match(bot, /confirmation\.status !== "pending"/);
  assert.match(bot, /actor: payLink\.user_id/);
});

test("payments page and UI render ledger, receipts, refunds and adjustments", () => {
  assert.match(page, /from\("ledger_entries"\)/);
  assert.match(page, /eq\("student_id", studentId \?\? ""\)/);
  assert.match(page, /createSignedUrl\(path, 3600\)/);
  assert.match(panel, /addLedgerAdjustmentAction/);
  assert.match(panel, /refundPaymentAction/);
  assert.match(panel, /ledger\.totalReceived/);
  assert.match(panel, /ledger\.history/);
});

test("every new ledger i18n key has six translations", () => {
  const keys = [...new Set([...panel.matchAll(/t\("([^"]+)"\)/g)].map((m) => m[1]))];
  for (const key of keys) {
    if (key.startsWith("ledger.kind.")) {
      assert.ok(messages.includes(`"${key}"`), `missing ${key}`);
      continue;
    }
    const match = messages.match(new RegExp(`"${key.replace(/\./g, "\\.")}": \\[([^\\]]+)\\]`));
    assert.ok(match, `missing translation for ${key}`);
    assert.equal(match[1].split('", "').length, 6, `expected 6 translations for ${key}`);
  }
});
