import { type Client, unavailable, unbound } from "../core/protocol.js";
import { hash } from "../core/text.js";
import { type Location, inspect, headLabel } from "../git/run.js";
import { projectIdentity, type Project, type Settings } from "../state/config.js";
import { directory, overlaps } from "./path.js";

export interface Binding {
  settings: Settings;
  client: Client;
  project: Project;
  location: Location;
  key: string;
}
export function lookup(settings: Settings, client: Client, location: Location): Binding {
  const project = settings.config.projects.find(
    (p) => p.git_common_dir === location.common && p.allowed_clients.includes(client),
  );
  if (
    !project?.git_identity ||
    project.git_identity !== projectIdentity(location.common, project.git_identity)
  )
    unbound();
  const { vault_path, git_dir } = settings.config;
  if ([settings.home, vault_path, git_dir].some((p) => overlaps(p, location.tree))) unbound();
  try {
    if (directory(vault_path) !== vault_path) unavailable();
  } catch {
    unavailable();
  }
  const key = hash(
    [settings.epoch, client, project.id, location.tree, location.gitDir, headLabel(location)].join(
      "\0",
    ),
  );
  return { settings, client, project, location, key };
}
export function locate(settings: Settings, client: Client, path: string): Binding {
  if (!settings.config.projects.some((p) => p.allowed_clients.includes(client))) unbound();
  return lookup(settings, client, inspect(path));
}
