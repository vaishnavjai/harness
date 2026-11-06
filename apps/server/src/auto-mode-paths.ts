import { homedir } from "node:os";

export interface AutoModePathOptions {
  homeDirectory?: string;
  userProfile?: string;
}

type NormalizedPath = { value: string; segments: string[]; root: string; windows: boolean; mac: boolean };

function normalizePath(input: string): NormalizedPath | null {
  if (!input || input.includes("\0") || input.startsWith("~") || /%[^%]+%|\$\{?[^}]+\}?/.test(input)) return null;
  const windows = /^[A-Za-z]:/.test(input) || input.includes("\\");
  const mac = /^\/Users\//i.test(input.replace(/\\/g, "/"));
  const path = input.replace(/\\/g, "/");
  if (path.startsWith("//")) return null;
  const drive = path.match(/^([A-Za-z]):(?:\/|$)/);
  if (windows && !drive && !path.startsWith("/")) return null;
  if (!windows && !path.startsWith("/")) return null;
  const root = drive ? `${drive[1]!.toUpperCase()}:` : "/";
  const rawSegments = (drive ? path.slice(2) : path).split("/");
  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  while (segments.at(-1) === "*" || segments.at(-1) === "**") segments.pop();
  if (segments.some((segment) => segment.includes("*") || segment.includes("?") || segment.includes("<") || segment.includes(">"))) return null;
  const insensitive = windows || mac;
  const normalizedRoot = insensitive ? root.toLowerCase() : root;
  const normalizedSegments = insensitive ? segments.map((segment) => segment.toLowerCase()) : segments;
  return { value: normalizedRoot + (normalizedSegments.length ? `${root === "/" ? "" : "/"}${normalizedSegments.join("/")}` : ""), segments: normalizedSegments, root: normalizedRoot, windows, mac };
}

function isAtOrBelow(path: NormalizedPath, protectedPath: string): boolean {
  const target = normalizePath(protectedPath);
  if (!target || path.root !== target.root) return false;
  const count = Math.min(path.segments.length, target.segments.length);
  for (let index = 0; index < count; index++) {
    const left = path.segments[index]!;
    const right = target.segments[index]!;
    if ((path.windows || path.mac || target.windows || target.mac) ? left.toLowerCase() !== right.toLowerCase() : left !== right) return false;
  }
  // Either side being a prefix means the granted directory covers protected data.
  return true;
}

function isAncestorOrEqual(path: NormalizedPath, descendant: NormalizedPath): boolean {
  if (path.root !== descendant.root || path.segments.length > descendant.segments.length) return false;
  return path.segments.every((segment, index) =>
    (path.windows || path.mac || descendant.windows || descendant.mac)
      ? segment.toLowerCase() === descendant.segments[index]!.toLowerCase()
      : segment === descendant.segments[index]);
}

function pathFor(root: string, ...parts: string[]): string {
  return `${root.replace(/[\\/]+$/, "")}/${parts.join("/")}`;
}

/**
 * True only for absolute, ordinary directories outside protected system and credential locations.
 * Symlinks and Windows junctions are not resolved, so protection is based on names in the path.
 */
export function isAutoModeExternalDirectoryAllowed(pattern: string, options: AutoModePathOptions = {}): boolean {
  const granted = normalizePath(pattern);
  if (!granted) return false;
  const home = normalizePath(options.homeDirectory ?? options.userProfile ?? process.env.USERPROFILE ?? homedir());
  if (!home) return false;
  const homePath = home.value;
  const engineToolOutput = pathFor(homePath, ".local", "share", "opencode", "tool-output");
  if (granted.value === normalizePath(engineToolOutput)?.value) return true;

  const protectedPaths = [
    "/etc", "/bin", "/sbin", "/usr", "/boot", "/dev", "/proc", "/sys", "/lib", "/var", "/private", "/System", "/Library",
    "C:/Windows", "C:/Program Files", "C:/Program Files (x86)", "C:/ProgramData", "C:/System Volume Information", "C:/$Recycle.Bin",
    ...["AppData", "AppData/Local", "AppData/Roaming", ".config", ".local", ".local/share", "Library"].map((part) => pathFor(homePath, ...part.split("/"))),
    pathFor(homePath, ".local", "share", "opencode"),
  ];
  // Windows system directories are protected at their canonical drive locations as well as on any drive.
  const lowerSegments = granted.segments.map((segment) => segment.toLowerCase());
  const secretNames = new Set([
    ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".netrc", ".npmrc", ".git-credentials",
    "keychains", "credentials", "1password", "bitwarden", "keepass", "exodus", "electrum", ".bitcoin", ".ethereum",
  ]);
  if (lowerSegments.some((segment) => secretNames.has(segment))) return false;
  if (lowerSegments.some((segment, index) => segment === "microsoft" && lowerSegments.slice(index + 1).some((item) => item === "protect"))) return false;
  for (const [index, segment] of lowerSegments.entries()) {
    if ((segment === "chrome" || segment === "edge" || segment === "brave-browser" || segment === "brave" || segment === "vivaldi") && lowerSegments[index + 1] === "user data") return false;
    if (segment === "firefox" && lowerSegments[index + 1] === "profiles") return false;
    if (segment === "safari") return false;
    if (segment === ".config" && ["gcloud", "gh"].includes(lowerSegments[index + 1] ?? "")) return false;
  }
  // Product data roots under the known Windows and macOS application-data parents.
  const productDataName = (parts: string[]) => parts.some((part, index) =>
    (["roaming", "application support"].includes(part.toLowerCase()) && /^(bbff|harness)/i.test(parts[index + 1] ?? "")));
  if (productDataName(lowerSegments)) return false;
  if (granted.segments.length === 0) return false; // filesystem or drive root
  if (isAncestorOrEqual(granted, home)) return false;
  if (granted.segments.length === 1 && /^(etc|bin|sbin|usr|boot|dev|proc|sys|lib|var|private|system|library|windows|program files(?: \(x86\))?|programdata|system volume information|\$recycle\.bin)$/i.test(granted.segments[0]!)) return false;
  if (protectedPaths.some((protectedPath) => isAtOrBelow(granted, protectedPath))) return false;
  return true;
}
