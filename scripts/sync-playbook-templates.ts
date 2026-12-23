/**
 * Rewrites src/features/projects/templates.generated.ts from the F.Labs playbook.
 * Run `pnpm sync:playbook` with flowkind-labs-web checked out next to this repo (or set
 * PLAYBOOK_DIR, e.g. from a worktree), after every playbook edit, then commit the result.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { HAND_WRITTEN_TEMPLATES } from "../src/features/projects/templates.js";
import {
  type PlaybookPlatform,
  playbookToTemplates,
  renderTemplatesFile,
} from "./playbook/to-templates.js";

const playbookDir = resolve(process.env.PLAYBOOK_DIR ?? "../flowkind-labs-web");
const entry = pathToFileURL(resolve(playbookDir, "content/playbook/index.ts")).href;
const { PLATFORMS } = (await import(entry)) as { PLATFORMS: PlaybookPlatform[] };

const templates = playbookToTemplates(
  PLATFORMS,
  HAND_WRITTEN_TEMPLATES.map((t) => t.id)
);
const checkedOn = Object.fromEntries(PLATFORMS.map((p) => [p.name, p.checkedOn]));
const out = resolve("src/features/projects/templates.generated.ts");
writeFileSync(out, renderTemplatesFile(templates, checkedOn));
execFileSync("pnpm", ["exec", "biome", "format", "--write", out], { stdio: "inherit" });

console.log(`Wrote ${templates.length} templates to ${out}`);
for (const t of templates) console.log(`  ${t.id}: ${t.milestones.length} milestones`);
