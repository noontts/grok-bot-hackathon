// OWNER: Teammate 3 — dashboard shell.
// TODO: Teammate 3 — task selection and empty-state polish.

import { Component, type ErrorInfo, type ReactNode } from "react";
import { AgentGraph } from "./components/AgentGraph";
import { ConfirmationCard } from "./components/ConfirmationCard";
import { MessageFeed } from "./components/MessageFeed";
import { StatusBar } from "./components/StatusBar";
import { TaskForm } from "./components/TaskForm";

function deploymentLabel(): string | null {
  const url = import.meta.env.VITE_CONVEX_URL?.trim();
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

class DashboardErrorBoundary extends Component<
  { children: ReactNode },
  { message: string | null }
> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: Error) {
    return { message: error.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Dashboard error", error, info.componentStack);
  }

  render() {
    if (this.state.message) {
      return (
        <p className="rounded-md border border-rose-900 bg-rose-950/50 px-4 py-3 text-sm text-rose-100">
          Convex query failed: {this.state.message}
        </p>
      );
    }
    return this.props.children;
  }
}

export default function App({ connected }: { connected: boolean }) {
  const deployment = deploymentLabel();

  return (
    <div className="min-h-screen overflow-x-hidden bg-stone-950 text-stone-100">
      <header className="border-b border-stone-800 px-6 py-5">
        <div className="mx-auto flex max-w-6xl flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.2em] text-amber-300">
              AgentLink
            </p>
            <h1 className="mt-1 text-2xl font-semibold text-stone-50">
              Agents finding each other
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-stone-400">
              Personal and business agents connect from outside and negotiate
              through this bridge. Demo data is simulated. This page only displays
              what the bridge stored.
            </p>
          </div>
          <p className="text-xs text-stone-500">
            {deployment ? `Connected to ${deployment}` : "Convex URL not set"}
          </p>
        </div>
      </header>

      <main className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6">
        {!connected ? (
          <p className="rounded-md border border-amber-900/80 bg-amber-950/40 px-4 py-3 text-sm text-amber-100">
            <span className="font-medium">VITE_CONVEX_URL is not set.</span> Copy{" "}
            <code>.env.example</code> to <code>.env.local</code>, paste the Convex URL
            from <code>npx convex dev</code>, and restart <code>npm run dev</code>.
            The layout below is a simulated preview and will not crash.
          </p>
        ) : null}

        <DashboardErrorBoundary>
          <TaskForm live={connected} />
          <StatusBar live={connected} />
          <div className="grid min-w-0 gap-4 lg:grid-cols-2">
            <AgentGraph live={connected} />
            <MessageFeed live={connected} />
          </div>
          <ConfirmationCard live={connected} />
        </DashboardErrorBoundary>
      </main>
    </div>
  );
}
