import { existsSync } from "node:fs";

/** Path of a file in the project folder. */
export const here = (p) => new URL(`../${p}`, import.meta.url);
if (existsSync(here(".env"))) process.loadEnvFile(here(".env"));
export const env = process.env;
export const num = (k, fallback) => (env[k] && Number.isFinite(Number(env[k])) ? Number(env[k]) : fallback);
