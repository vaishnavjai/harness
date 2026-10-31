import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  runModes,
  WorkspaceRunModeContent,
  WorkspaceRunModePicker,
} from "../src/react-app/domains/session/surface/composer/workspace-run-mode-menu";
import { DropdownMenu } from "../src/components/ui/dropdown-menu";
import type { HarnessServerClient, WorkspaceRunModeResponse } from "../src/app/lib/harness-server";

function createMockClient(mode: "default" | "approve" | "run-everything"): HarnessServerClient {
  return {
    baseUrl: "http://127.0.0.1:4000",
    getWorkspaceRunMode: async () => ({
      mode,
      catchAll: mode === "approve" ? "ask" : mode === "run-everything" ? "allow" : null,
      supported: true,
      path: "/test/opencode.json",
      refreshPending: false,
    }),
    setWorkspaceRunMode: async () => {
      throw new Error("Should not be called");
    },
  } as unknown as HarnessServerClient;
}

describe("runModes constant", () => {
  test("only includes approve and default modes", () => {
    const values = runModes.map((m) => m.value);
    expect(values).toEqual(["approve", "default"]);
    expect(values).not.toContain("run-everything");
  });
});

describe("WorkspaceRunModePicker trigger", () => {
  test("renders default mode trigger with correct label and icon", () => {
    const queryClient = new QueryClient();
    const client = createMockClient("default");
    queryClient.setQueryData(["workspace-run-mode", client.baseUrl, "ws_1"], {
      mode: "default",
      catchAll: null,
      supported: true,
      path: "/test/opencode.json",
      refreshPending: false,
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRunModePicker client={client} workspaceId="ws_1" busy={false} />
      </QueryClientProvider>
    );

    expect(html).toContain('aria-label="Workspace run mode: Workspace defaults"');
    expect(html).toContain('title="Workspace run mode: Workspace defaults"');
    expect(html).toContain("lucide-shield-check");
    expect(html).not.toContain("text-orange-600");
  });

  test("renders approve mode trigger with correct label and icon", () => {
    const queryClient = new QueryClient();
    const client = createMockClient("approve");
    queryClient.setQueryData(["workspace-run-mode", client.baseUrl, "ws_1"], {
      mode: "approve",
      catchAll: "ask",
      supported: true,
      path: "/test/opencode.json",
      refreshPending: false,
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRunModePicker client={client} workspaceId="ws_1" busy={false} />
      </QueryClientProvider>
    );

    expect(html).toContain('aria-label="Workspace run mode: Ask before actions"');
    expect(html).toContain('title="Workspace run mode: Ask before actions"');
    expect(html).toContain("lucide-hand");
    expect(html).not.toContain("text-orange-600");
  });

  test("renders run-everything as disabled/warning trigger", () => {
    const queryClient = new QueryClient();
    const client = createMockClient("run-everything");
    queryClient.setQueryData(["workspace-run-mode", client.baseUrl, "ws_1"], {
      mode: "run-everything",
      catchAll: "allow",
      supported: true,
      path: "/test/opencode.json",
      refreshPending: false,
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRunModePicker client={client} workspaceId="ws_1" busy={false} />
      </QueryClientProvider>
    );

    expect(html).toContain('aria-label="Workspace run mode: Run everything (not available in this build)"');
    expect(html).toContain('title="Workspace run mode: Run everything (not available in this build)"');
    expect(html).toContain("lucide-shield-alert");
    expect(html).toContain("text-orange-600");
  });
});

describe("WorkspaceRunModeContent", () => {
  test("renders approve and default radio items but NOT run-everything", () => {
    const onSelect = mock(() => {});
    const modeState: WorkspaceRunModeResponse = {
      mode: "default",
      catchAll: null,
      supported: true,
      path: "/test/opencode.json",
      refreshPending: false,
    };

    const html = renderToStaticMarkup(
      <DropdownMenu open>
        <WorkspaceRunModeContent mode={modeState} locked={false} onSelect={onSelect} />
      </DropdownMenu>
    );

    expect(html).toContain('data-testid="run-mode-approve"');
    expect(html).toContain('data-testid="run-mode-default"');
    expect(html).not.toContain('data-testid="run-mode-run-everything"');
    expect(html).not.toContain("data-testid=\"run-mode-run-everything-disabled\"");
    expect(html).not.toContain("Keep going");
  });

  test("renders read-only notice when existing workspace mode is run-everything", () => {
    const onSelect = mock(() => {});
    const modeState: WorkspaceRunModeResponse = {
      mode: "run-everything",
      catchAll: "allow",
      supported: true,
      path: "/test/opencode.json",
      refreshPending: false,
    };

    const html = renderToStaticMarkup(
      <DropdownMenu open>
        <WorkspaceRunModeContent mode={modeState} locked={false} onSelect={onSelect} />
      </DropdownMenu>
    );

    expect(html).toContain('data-testid="run-mode-approve"');
    expect(html).toContain('data-testid="run-mode-default"');
    expect(html).not.toContain('data-testid="run-mode-run-everything"');
    expect(html).toContain('data-testid="run-mode-run-everything-disabled"');
    expect(html).toContain("Run everything (not available in this build)");
    expect(html).toContain("This workspace is in run-everything mode, which is not available in this build.");
  });
});
