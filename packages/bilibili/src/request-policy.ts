import type {
  RequestContext,
  SearchAdmission,
  SearchPolicyOptions,
  SearchPolicyState,
} from "./model.js";
import { AdaptiveSearchPolicy } from "./search-policy.js";

export interface RequestPolicyOptions extends Pick<
  SearchPolicyOptions,
  "now" | "sleep" | "random"
> {
  states?: ReadonlyMap<string, SearchPolicyState>;
  save?: (key: string, state: SearchPolicyState) => Promise<void>;
}

function pathKey(address: string) {
  const url = new URL(address);
  return url.hostname + url.pathname;
}

/**
 * 每个上游接口路径各有一套节奏：自己排队，被拒后只暂停这个路径。
 * 键是主机名加路径，查询参数不计入。
 */
export class BilibiliRequestPolicy implements SearchAdmission {
  private readonly paths = new Map<string, AdaptiveSearchPolicy>();
  private readonly clock: Pick<SearchPolicyOptions, "now" | "sleep" | "random">;
  private readonly save: NonNullable<RequestPolicyOptions["save"]>;

  constructor({
    states,
    save = async () => {},
    ...clock
  }: RequestPolicyOptions = {}) {
    this.clock = clock;
    this.save = save;
    for (const [key, state] of states ?? []) this.add(key, state);
  }

  private add(key: string, state?: SearchPolicyState) {
    const path = new AdaptiveSearchPolicy({
      ...this.clock,
      state,
      save: (snapshot) => this.save(key, snapshot),
    });
    this.paths.set(key, path);
    return path;
  }

  assertAvailable(address: string, label: string) {
    this.paths.get(pathKey(address))?.assertAvailable(label);
  }

  run<T>(
    operation: () => T | Promise<T>,
    signal: AbortSignal | undefined,
    address: string,
    context?: RequestContext<T>,
  ) {
    const key = pathKey(address);
    return (this.paths.get(key) ?? this.add(key)).run(
      operation,
      signal,
      context,
    );
  }

  snapshot(address: string) {
    const path = this.paths.get(pathKey(address));
    return (path ?? new AdaptiveSearchPolicy(this.clock)).snapshot();
  }

  snapshots() {
    return Array.from(
      this.paths,
      ([key, path]) => [key, path.snapshot()] as const,
    );
  }
}
