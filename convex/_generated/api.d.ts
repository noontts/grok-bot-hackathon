/* eslint-disable */
  /**
   * Generated `api` utility.
   *
   * THIS CODE IS AUTOMATICALLY GENERATED.
   *
   * To regenerate, run `npx convex dev`.
   * @module
   */
  
  import type { ApiFromModules, FilterApi, FunctionReference } from "convex/server";
  import type * as agents from "../agents.js";
import type * as broker from "../broker.js";
import type * as http from "../http.js";
import type * as messages from "../messages.js";
import type * as reset from "../reset.js";
import type * as tasks from "../tasks.js";
import type * as webhooks from "../webhooks.js";

  /**
   * A utility for referencing Convex functions in your app's API.
   *
   * Usage:
   * ```js
   * const myFunctionReference = api.myModule.myFunction;
   * ```
   */
  declare const fullApi: ApiFromModules<{
    "agents": typeof agents,
"broker": typeof broker,
"http": typeof http,
"messages": typeof messages,
"reset": typeof reset,
"tasks": typeof tasks,
"webhooks": typeof webhooks,
  }>;
  export declare const api: FilterApi<typeof fullApi, FunctionReference<any, "public">>;
  export declare const internal: FilterApi<typeof fullApi, FunctionReference<any, "internal">>;
  