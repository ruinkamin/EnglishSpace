import { after, test } from "node:test";
import assert from "node:assert/strict";
import { getPublicSupabaseConfig } from "../lib/supabase/config.ts";

const names = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
];
const original = names.map((name) => process.env[name]);

after(() => {
  names.forEach((name, index) => {
    if (original[index] === undefined) delete process.env[name];
    else process.env[name] = original[index];
  });
});

test("supports a publishable key when the legacy variable is absent", () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid";
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable-test-key";
  assert.deepEqual(getPublicSupabaseConfig(), {
    url: "https://example.invalid",
    key: "publishable-test-key",
  });
});

test("preserves precedence of an existing anon key", () => {
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "legacy-test-key";
  assert.equal(getPublicSupabaseConfig()?.key, "legacy-test-key");
});

test("requires a project URL and at least one key", () => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  assert.equal(getPublicSupabaseConfig(), null);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid";
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  assert.equal(getPublicSupabaseConfig(), null);
});
