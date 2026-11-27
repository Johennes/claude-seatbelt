// What the profiles file is and how it is read, shared by the sandbox launcher,
// which validates every key in it, and the picker, which only needs the names.

import fs from "node:fs";
import path from "node:path";

/** The profiles shipped with the tool, beside dist/ in an installed package. */
export const PROFILES_FILE = path.join(import.meta.dirname, "..", "profiles.jsonc");

/** A profile's name and the one line written for whoever reads the file. */
export interface ProfileSummary {
  name: string;
  description: string;
}

/**
 * The profiles by name and description, in file order. Lenient on purpose: the
 * sandbox launcher is what refuses a malformed profile, with a message naming
 * the problem; a menu that could not open would hide that message behind its
 * own.
 */
export function listProfiles(file = PROFILES_FILE): ProfileSummary[] {
  const parsed: unknown = JSON.parse(stripJsonComments(fs.readFileSync(file, "utf8")));
  if (typeof parsed !== "object" || parsed === null) return [];
  return Object.entries(parsed).map(([name, value]) => ({
    name,
    description:
      typeof value === "object" &&
      value !== null &&
      typeof Reflect.get(value, "description") === "string"
        ? (Reflect.get(value, "description") as string)
        : "",
  }));
}

/** Replace line and block comments in the source string with nothing. */
export function stripJsonComments(source: string): string {
  let result = "";
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < source.length; index++) {
    // charAt rather than indexing: it yields "" past the end instead of
    // undefined, which keeps the comparisons below honest.
    const char = source.charAt(index);
    const next = source.charAt(index + 1);

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
        result += char;
      }
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        index++;
      } else if (char === "\n") {
        result += char;
      }
      continue;
    }

    if (inString) {
      result += char;
      if (char === "\\") {
        // Whatever follows a backslash is literal, including a quote.
        result += next;
        index++;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      result += char;
    } else if (char === "/" && next === "/") {
      inLineComment = true;
      index++;
    } else if (char === "/" && next === "*") {
      inBlockComment = true;
      index++;
    } else {
      result += char;
    }
  }

  return result;
}
