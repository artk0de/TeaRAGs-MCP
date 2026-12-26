/**
 * Shape checks shared by the readers of `<root>/.tea-rags/` files. Each failure
 * is a `ProjectConfigError` naming the file and the field.
 */

import { ProjectConfigError } from "./project-config-errors.js";

export const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function requireText(path: string, field: string, value: unknown): string {
  if (value === undefined) throw new ProjectConfigError(path, `${field}: required`);
  if (typeof value !== "string" || value.trim() === "") {
    throw new ProjectConfigError(path, `${field}: must be a non-empty string`);
  }
  return value;
}

export function requireGlobs(path: string, field: string, value: unknown, nonEmpty: boolean): string[] {
  if (!Array.isArray(value) || !value.every((glob) => typeof glob === "string")) {
    throw new ProjectConfigError(path, `${field}: must be a list of glob strings`);
  }
  if (nonEmpty && value.length === 0) throw new ProjectConfigError(path, `${field}: must not be empty`);
  return value;
}
