import { describe, expect, test } from "bun:test";
import { isAutoModeExternalDirectoryAllowed, type AutoModePathOptions } from "./auto-mode-paths.js";

const win = { homeDirectory: "C:\\Users\\GHOST", userProfile: "C:\\Users\\GHOST" };
const posix = { homeDirectory: "/home/u" };
type PathCase = [string, AutoModePathOptions, boolean];
const pathCase = (path: string, options: AutoModePathOptions, allowed: boolean): PathCase => [path, options, allowed];

describe("auto mode external directory paths", () => {
  const rows: PathCase[] = [
    // Ordinary user-selected locations.
    ...["Downloads", "Documents", "Desktop", "Projects", "work", "notes", "Pictures", "Videos", "Music", "OneDrive", "src", "repo", "data", "temp", "foo", "bar"].flatMap((name) => [
      pathCase(`C:\\Users\\GHOST\\${name}\\*`, win, true),
      pathCase(`C:\\Users\\GHOST\\${name}`, win, true),
    ]),
    ["D:\\work\\app\\*", win, true], ["D:/work/app", win, true], ["D:\\work\\app\\src\\*", win, true],
    ["C:\\Users\\GHOST\\Downloads\\..\\Downloads\\x", win, true],
    ["c:/Users/GHOST/Downloads/x/*", win, true], ["C:/Users/GHOST/Downloads/x\\*", win, true],
    ["C:\\Users/GHOST\\Documents\\mixed/slashes/*", win, true], ["C:\\Users\\GHOST\\Desktop\\..\\Documents", win, true],
    ["/home/u/projects/x", posix, true], ["/home/u/projects/x/*", posix, true], ["/home/u/Documents/*", posix, true],
    ["/tmp/x", posix, true], ["/tmp/x/*", posix, true], ["/various/path", posix, true], ["/opt/work/x", posix, true],
    ["/home/u/projects/a/../x", posix, true], ["/home/u/projects/./x", posix, true], ["/home/u/projects//x", posix, true],
    ["C:\\Users\\GHOST\\.local\\share\\opencode\\tool-output", win, true],
    ["C:\\Users\\GHOST\\.local\\share\\opencode\\tool-output\\*", win, true],
    ["C:\\Users\\GHOST\\.local\\share\\opencode\\tool-output\\child\\*", win, false],
    ["C:/Users/GHOST/.local/share/opencode/tool-output/*", win, true],
    ["c:/users/ghost/.LOCAL/share/opencode/tool-output/**", win, true],
    ["/home/u/.local/share/opencode/tool-output", posix, true], ["/home/u/.local/share/opencode/tool-output/*", posix, true],
    ["/home/u/.local/share/opencode/tool-output\\*", posix, true],
    // System and root coverage.
    ["C:\\", win, false], ["C:\\*", win, false], ["/", posix, false], ["/*", posix, false],
    ["C:\\Windows\\System32\\*", win, false], ["C:/Windows", win, false], ["C:/Program Files/App", win, false],
    ["C:/Program Files (x86)/*", win, false], ["C:/ProgramData/x", win, false], ["C:/$Recycle.Bin/x", win, false],
    ["/etc/*", posix, false], ["/usr/local/*", posix, false], ["/bin", posix, false], ["/sbin/x", posix, false],
    ["/boot/x", posix, false], ["/dev/x", posix, false], ["/proc/x", posix, false], ["/sys/x", posix, false],
    ["/lib/x", posix, false], ["/var/x", posix, false], ["/private/x", posix, false], ["/System/Library", posix, false],
    // Home roots and profile coverage.
    ["C:\\Users\\GHOST", win, false], ["C:\\Users\\GHOST\\*", win, false], ["C:\\Users\\GHOST\\AppData\\*", win, false],
    ["C:\\Users\\GHOST\\AppData\\Local", win, false], ["C:\\Users\\GHOST\\AppData\\Roaming\\BBFF Desktop\\*", win, false],
    ["/home/u", posix, false], ["/home/u/*", posix, false], ["/home/u/.config", posix, false], ["/home/u/.local/share/*", posix, false],
    // Credentials, browsers, app data, and engine secrets.
    ...[".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".netrc", ".npmrc", ".git-credentials", "Keychains", "Credentials", "1Password", "Bitwarden", "KeePass", "Exodus", "Electrum", ".bitcoin", ".ethereum"].map((name) => pathCase(`C:\\Users\\GHOST\\${name}\\*`, win, false)),
    ["C:\\Users\\GHOST\\.config\\gcloud\\*", win, false], ["C:\\Users\\GHOST\\.config\\gh\\*", win, false],
    ["C:\\Users\\GHOST\\AppData\\Roaming\\Harness Preview\\*", win, false], ["/home/u/Library/Application Support/Harness Preview", posix, false],
    ["C:\\Users\\GHOST\\.local\\share\\opencode\\*", win, false], ["C:\\Users\\GHOST\\.local\\share\\opencode\\auth.json", win, false],
    ["/home/u/.local/share/opencode/*", posix, false], ["/home/u/.local/share/opencode/auth.json", posix, false],
    ["C:\\Users\\GHOST\\AppData\\Local\\Google\\Chrome\\User Data\\Default", win, false],
    ["C:\\Users\\GHOST\\AppData\\Local\\Microsoft\\Edge\\User Data\\*", win, false],
    ["C:\\Users\\GHOST\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data", win, false],
    ["C:\\Users\\GHOST\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\*", win, false],
    ["/home/u/.config/google-chrome/User Data", posix, false], ["/home/u/.mozilla/firefox/Profiles/default", posix, false],
    ["/home/u/Library/Safari", posix, false],
    // Malformed, relative, ambiguous, or network paths.
    ["C:\\Users\\GHOST\\Downloads\\..\\.ssh", win, false], ["\\\\host\\share\\x", win, false], ["//host/share/x", posix, false],
    ["relative/path", posix, false], ["~/x", posix, false], ["%USERPROFILE%\\x", win, false], ["", win, false],
    ["C:\\Users\\GHOST\\*\\secret", win, false], ["C:\\Users\\GHOST\\Docs\\x\0y", win, false],
  ];

  test(`table of ${rows.length} paths`, () => {
    expect(rows.length).toBeGreaterThanOrEqual(60);
    expect(rows.filter(([path, options, expected]) => isAutoModeExternalDirectoryAllowed(path, options) !== expected)).toEqual([]);
  });
});
