/**
 * Relevance scoring for the RELEVANCE_PROMPT verdict.
 *
 * The prompt asks for facts only; every judgement happens here, because benching
 * showed the small model cannot weigh proportions (scripts/llm-bench/).
 *
 * Policy below: a fullstack role survives on a Node/TypeScript server side with
 * no advertised backend tilt; a JVM/Go/.NET/Python/Ruby core takes it out.
 */

/** Areas that count as relevant for a Frontend/React engineer. */
export const FRONTEND_AREAS = new Set(['frontend', 'frontend-web', 'fullstack']);

/** Server-side stacks that keep a fullstack role in scope (same TS/JS world). */
export const JS_BACKEND_RE =
  /\b(node(\.?js)?|nest(\.?js)?|express(\.?js)?|fastify|deno|bun|hono|koa|next(\.?js)?|remix|nuxt|typescript|javascript)\b/i;

/** Server-side stacks that take a fullstack role out of scope. */
export const OTHER_BACKEND_RE =
  /\b(python|django|flask|fastapi|go|golang|java|spring|kotlin|ktor|scala|c#|csharp|\.net|dotnet|asp\.net|ruby|rails|php|laravel|symfony|rust|elixir|phoenix|perl|c\+\+)\b/i;

/** Browser UI frameworks that count toward the frontend side. */
export const FRONTEND_FW_RE =
  /\b(react|next(\.?js)?|vue|nuxt|svelte|angular|ember|solid(\.?js)?)\b/i;

/**
 * A posting stating its own backend tilt: the one signal marking a Node-stack
 * role too backend-focused. Matched on body text, where a title cannot override.
 */
export const BACKEND_FOCUS_RE =
  /\b(back[- ]?end[- ](heavy|leaning|focused|first)|be[- ]heavy|mostly ap[is]s?|primarily server[- ]side|server[- ]side[- ]heavy|occasional front[- ]?end|home base is back[- ]?end)\b/i;

/**
 * This much infrastructure with the UI below `MIN_FRONTEND_SHARE` is a devops
 * job however it labels itself. Read off MERGED_PROMPT's `workSplit`.
 *
 * Both halves are needed: `area` alone answers `fullstack` on a Node backend,
 * and the devops share alone cannot separate one from a keep. The tests pin both.
 *
 * Re-benching has two traps: production sends `URL: <url>\n\n<body>` and the bare
 * body moves the numbers, and WHERE the ask sits in MERGED_PROMPT moves them too.
 */
const MAX_DEVOPS_SHARE = 20;
const MIN_FRONTEND_SHARE = 35;

export interface RelevanceScore {
  isRelevant: boolean;
  /** For the logs: the resolved area, plus the score for fullstack. */
  reason: string;
}

/**
 * Scores the v19 shape ({area, mainBackendLang, mainFrontendFw, cloudHeavy});
 * callers fall back to a plain `isRelevant` boolean when no `area` is emitted.
 *
 * A fullstack role starts at 2 and has to survive its own stack; relevant at
 * >= 2. Every adjustment below is pinned by tests/relevance-score.test.ts.
 */
export function scoreRelevance(parsed: Record<string, unknown>, body: string): RelevanceScore {
  const area = String(parsed.area ?? parsed.primaryActivity ?? '')
    .toLowerCase()
    .trim();
  const backend = String(parsed.mainBackendLang ?? '');
  const frontend = String(parsed.mainFrontendFw ?? '');

  // Out of scope whatever the title claims ("Senior AWS Full Stack Developer").
  if (parsed.cloudHeavy === true) return { isRelevant: false, reason: 'devops[cloud]' };

  // Only the merged prompt emits workSplit; on the per-gate local route it is
  // absent, both shares read 0, and this gate is a no-op.
  const split = parsed.workSplit as Record<string, unknown> | undefined;
  const devopsShare = Number(split?.devops ?? 0);
  const frontendShare = Number(split?.frontend ?? 0);
  if (split && devopsShare >= MAX_DEVOPS_SHARE && frontendShare < MIN_FRONTEND_SHARE) {
    return { isRelevant: false, reason: `devops[share ${devopsShare}/ui ${frontendShare}]` };
  }

  // Angular is excluded by policy and the model labels it "frontend", so the
  // stack decides. Only the PRIMARY framework is reported, so React is safe.
  if (frontend && FRONTEND_FW_RE.test(frontend) && /\bangular/i.test(frontend)) {
    return { isRelevant: false, reason: 'angular[stack]' };
  }

  if (area !== 'fullstack') {
    return { isRelevant: FRONTEND_AREAS.has(area), reason: area || 'unknown' };
  }

  let score = 2;
  if (FRONTEND_FW_RE.test(frontend)) score += 1;
  if (OTHER_BACKEND_RE.test(backend)) score -= 2;
  if (BACKEND_FOCUS_RE.test(body)) score -= 2;
  const family = OTHER_BACKEND_RE.test(backend)
    ? 'other'
    : JS_BACKEND_RE.test(backend)
      ? 'js'
      : 'none';
  return { isRelevant: score >= 2, reason: `fullstack[${family}] ${score}` };
}
