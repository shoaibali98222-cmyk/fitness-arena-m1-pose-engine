/**
 * Build-output secret scanner. Used by tools/verify-app-build.ts to stop a privileged Supabase credential from
 * being published inside the app. Anything under VITE_ that Vite reads is copied into the shipped JavaScript, and the
 * runtime guard in app/src/auth/authConfig.ts only REFUSES to use a secret key; it does not keep it out of the file.
 *
 * Flags:
 *  - Supabase secret keys: "sb_secret_" followed by a key-length body.
 *  - Legacy service-role keys: JWTs whose payload says role = "service_role".
 * Allows:
 *  - Publishable keys ("sb_publishable_...") and legacy anon JWTs, which are meant for browsers.
 *  - The bare text "sb_secret_" with no key body. The app's own guard contains it, so it is in every build.
 *
 * DESIGN RULE: nothing returned or formatted here ever contains a matched value, or any part of one. A finding
 * is only a kind and a count, so build logs, CI output and screenshots cannot leak what was found.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { jwtRole } from "../app/src/auth/authConfig.ts";

export type SecretKind = "secret_key" | "service_role_jwt";

export interface SecretFinding {
  kind: SecretKind;
  count: number;
}

export interface FileFindings {
  /** Path relative to the scanned directory, with "/" separators. */
  file: string;
  findings: SecretFinding[];
}

/** "sb_secret_" plus at least 16 key characters. The guard's own literal has no body, so it never matches. */
const SECRET_KEY = /sb_secret_[A-Za-z0-9_-]{16,}/g;
/** Three base64url parts; the first two start with "eyJ", which is how a JSON object `{"` begins. */
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;

export function scanText(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];

  const secretKeys = text.match(SECRET_KEY)?.length ?? 0;
  if (secretKeys > 0) findings.push({ kind: "secret_key", count: secretKeys });

  let serviceRoleTokens = 0;
  for (const match of text.matchAll(JWT_SHAPE)) {
    if (jwtRole(match[0]) === "service_role") serviceRoleTokens += 1;
  }
  if (serviceRoleTokens > 0) findings.push({ kind: "service_role_jwt", count: serviceRoleTokens });

  return findings;
}

/** Scans every file under `dir`, whatever its extension (source maps and JSON can hold values too). */
export function scanDirectory(dir: string): FileFindings[] {
  if (!existsSync(dir)) return [];
  const results: FileFindings[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current).sort()) {
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      // latin1 reads any bytes without throwing, so binary files are scanned safely.
      const findings = scanText(readFileSync(full, "latin1"));
      if (findings.length > 0) {
        results.push({ file: path.relative(dir, full).split(path.sep).join("/"), findings });
      }
    }
  };
  walk(dir);
  return results;
}

const KIND_LABELS: Record<SecretKind, string> = {
  secret_key: "a Supabase secret key (sb_secret_)",
  service_role_jwt: "a legacy Supabase service_role key",
};

/** One line per kind found in a file. Names the file and the kind only, never the value. */
export function describeFindings(file: string, findings: readonly SecretFinding[]): string[] {
  return findings.map(
    (f) => `${file} contains ${KIND_LABELS[f.kind]} (${f.count} occurrence${f.count === 1 ? "" : "s"}; value not shown)`,
  );
}

export const SECRET_REMEDIATION =
  "Remove the key from every VITE_* variable and the build environment, rotate it in Supabase, then rebuild. " +
  "Only the project URL and the publishable key may be used in the browser.";
