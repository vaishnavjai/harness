import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  PUBLIC_DESKTOP_DISTRIBUTION,
  CLOUD_DESKTOP_DISTRIBUTION,
  ENTERPRISE_DESKTOP_DISTRIBUTION,
} from "./desktop-distribution.mjs";
import {
  deriveAutoDevProfileName,
  resolveAppIdentifier,
  resolveStorageIdentifier,
  resolveUserDataPath,
} from "./dev-profile.mjs";

const PROD_APP_IDENTIFIER = "com.vaishnavjai.harness";
const DEV_APP_IDENTIFIER = "com.vaishnavjai.harness.dev";
const APP_DATA_PATH = path.join("tmp", "appData");

function resolveProfile({
  appIdentifierOverride = "",
  appRootPath = path.join("tmp", "harness"),
  devProfile = "",
  isDevMode = true,
  isPackaged = false,
  userDataOverride = "",
} = {}) {
  const baseAppIdentifier = isDevMode ? DEV_APP_IDENTIFIER : PROD_APP_IDENTIFIER;
  const appIdentifier = resolveAppIdentifier({
    appIdentifierOverride,
    appRootPath,
    baseAppIdentifier,
    devAppIdentifier: DEV_APP_IDENTIFIER,
    devProfile,
    isDevMode,
    isPackaged,
  });
  return {
    appIdentifier,
    userDataPath: resolveUserDataPath({
      appDataPath: APP_DATA_PATH,
      appIdentifier,
      userDataOverride,
    }),
  };
}

test("unset HARNESS_DEV_PROFILE keeps the legacy dev identifier", () => {
  const profile = resolveProfile();

  assert.equal(profile.appIdentifier, DEV_APP_IDENTIFIER);
  assert.equal(profile.userDataPath, path.join(APP_DATA_PATH, DEV_APP_IDENTIFIER));
});

test("auto dev profile is stable for one worktree and different for another", () => {
  const firstPath = path.join("tmp", "worktrees", "harness");
  const secondPath = path.join("tmp", "other", "harness");
  const firstProfile = deriveAutoDevProfileName(firstPath);

  assert.equal(deriveAutoDevProfileName(firstPath), firstProfile);
  assert.notEqual(deriveAutoDevProfileName(secondPath), firstProfile);
  assert.match(firstProfile, /^harness-[a-f0-9]{10}$/);
});

test("named dev profile is sanitized into the dev app identifier", () => {
  const profile = resolveProfile({ devProfile: "  Feature/Profile: 01  " });

  assert.equal(profile.appIdentifier, `${DEV_APP_IDENTIFIER}.feature-profile-01`);
  assert.equal(profile.userDataPath, path.join(APP_DATA_PATH, `${DEV_APP_IDENTIFIER}.feature-profile-01`));
});

test("HARNESS_ELECTRON_USERDATA beats HARNESS_DEV_PROFILE for the profile directory", () => {
  const explicitUserData = path.join("tmp", "explicit-user-data");
  const profile = resolveProfile({ devProfile: "auto", userDataOverride: explicitUserData });

  assert.equal(profile.userDataPath, explicitUserData);
});

test("packaged mode ignores HARNESS_DEV_PROFILE", () => {
  const profile = resolveProfile({ devProfile: "auto", isPackaged: true });

  assert.equal(profile.appIdentifier, DEV_APP_IDENTIFIER);
  assert.equal(profile.userDataPath, path.join(APP_DATA_PATH, DEV_APP_IDENTIFIER));
});

test("packaged-mode user data path uses storageIdentifier even if appIdentifier differs", () => {
  const distributions = [
    { name: "public", dist: PUBLIC_DESKTOP_DISTRIBUTION },
    { name: "cloud", dist: CLOUD_DESKTOP_DISTRIBUTION },
    { name: "enterprise", dist: ENTERPRISE_DESKTOP_DISTRIBUTION },
  ];

  for (const { dist } of distributions) {
    const altered = {
      ...dist,
      appIdentifier: "com.example.rebranded.desktop",
    };

    const storageIdentifier = resolveStorageIdentifier({
      baseStorageIdentifier: altered.storageIdentifier,
      devStorageIdentifier: `${altered.storageIdentifier}.dev`,
      isDevMode: false,
      isPackaged: true,
    });

    const userDataPath = resolveUserDataPath({
      appDataPath: APP_DATA_PATH,
      storageIdentifier,
      appIdentifier: altered.appIdentifier,
    });

    assert.equal(userDataPath, path.join(APP_DATA_PATH, "com.vaishnavjai.harness"));
    assert.notEqual(altered.appIdentifier, "com.vaishnavjai.harness");

    const directDistPath = resolveUserDataPath({
      appDataPath: APP_DATA_PATH,
      distribution: altered,
    });
    assert.equal(directDistPath, path.join(APP_DATA_PATH, "com.vaishnavjai.harness"));
  }
});

test("dev mode applies dev suffixes to storage identifier for on-disk paths", () => {
  const devStorageIdentifier = `${PUBLIC_DESKTOP_DISTRIBUTION.storageIdentifier}.dev`;
  const baseStorage = resolveStorageIdentifier({
    baseStorageIdentifier: devStorageIdentifier,
    devStorageIdentifier,
    isDevMode: true,
    isPackaged: false,
  });
  assert.equal(baseStorage, "com.vaishnavjai.harness.dev");

  const profiledStorage = resolveStorageIdentifier({
    baseStorageIdentifier: devStorageIdentifier,
    devStorageIdentifier,
    devProfile: "my-feature",
    isDevMode: true,
    isPackaged: false,
  });
  assert.equal(profiledStorage, "com.vaishnavjai.harness.dev.my-feature");

  const userDataPath = resolveUserDataPath({
    appDataPath: APP_DATA_PATH,
    storageIdentifier: profiledStorage,
    appIdentifier: "com.example.rebranded.dev.my-feature",
  });
  assert.equal(userDataPath, path.join(APP_DATA_PATH, "com.vaishnavjai.harness.dev.my-feature"));
});

test("app-identifier override mapped to storageIdentifierOverride isolates user data path", () => {
  const appIdentifierOverride = "com.vaishnavjai.harness.dev.custom-profile";
  const devStorageIdentifier = `${PUBLIC_DESKTOP_DISTRIBUTION.storageIdentifier}.dev`;

  // Mapped as in main.mjs: storage override falls back to appIdentifier when storage identifier is unset/empty
  const storageIdentifier = resolveStorageIdentifier({
    storageIdentifierOverride: appIdentifierOverride,
    baseStorageIdentifier: devStorageIdentifier,
    devStorageIdentifier,
    isDevMode: true,
    isPackaged: false,
  });

  assert.equal(storageIdentifier, appIdentifierOverride);

  const userDataPath = resolveUserDataPath({
    appDataPath: APP_DATA_PATH,
    storageIdentifier,
    appIdentifier: appIdentifierOverride,
  });

  assert.equal(userDataPath, path.join(APP_DATA_PATH, appIdentifierOverride));
});
