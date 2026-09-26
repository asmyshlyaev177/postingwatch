import { jsonrepair } from 'jsonrepair';
import {
  FRONTEND_AREAS,
  FRONTEND_FW_RE,
  JS_BACKEND_RE,
  OTHER_BACKEND_RE,
  BACKEND_FOCUS_RE,
  scoreRelevance,
} from '@jobbot/core/relevance-score';

// Prompt variants + verdict parsing for the relevance bench (relevance.eval.ts).
// The prompt body mirrors RELEVANCE_PROMPT in .env.

// ── Prompt variants ──────────────────────────────────────────────────────────
// Each must instruct the model to return JSON; parseAreaVerdict() routes the
// output by shape — a `tech` list, v19's primary-stack fields, v18's stack
// lists, or a bare `area`/`isRelevant`.
//
// These five are the top five by accuracy on the 26-case fixture
// (granite4.1:8b, T=0). Lower scorers were dropped — v13-text-anchors (0.731,
// the previous production prompt), v14-xml and v16-weight-field (0.769) — and
// `git log` has them for a rematch.
//
//   v19-primary-stack   1.000   ACTIVE (1.000 over 2 trials × 26 cases)
//   v20-tech-rating     0.962
//   v18-stack-extract   0.962 / 0.923 across two runs — unstable, see its note
//   v15-xml-precision   0.808
//   v17-be-demote       0.808
//
// The jump from 0.808 to 0.962 is the point where the prompt stops asking the
// model to weigh UI-vs-server proportion and starts asking it only to name
// things, leaving the weighing to src/relevance-score.ts.

export const ACTIVE_PROMPT = 'v19-primary-stack';

export const PROMPTS: Record<string, string> = {
  // XML plus a precision override, targeting the plain-XML variant's false
  // positives: "Fullstack (BE-Heavy)" Golang and AWS-heavy roles leaking
  // through. Demotes backend/cloud-heavy work even under a Fullstack title
  // while keeping the browser-UI recall guard. Still misses every posting whose
  // backend tilt is implicit rather than self-labelled.
  'v15-xml-precision': `<task>
Classify the job. Output JSON: {"area": "<one of: frontend, angular, backend, fullstack, mobile, devops, data, cms, management, qa, aitraining, other>"}. The text is a LinkedIn page with chrome — read the role NAME and the responsibilities.
</task>

<anchor_rules order="first match wins">
- aitraining: the deliverable is data/labels/ratings to train or evaluate AI models (AI Trainer, Data Annotator, LLM Trainer, RLHF, rate/rank AI outputs). NOT a role that merely uses Copilot or ships AI features in code.
- angular: a frontend/UI role whose PRIMARY or ONLY framework is Angular/AngularJS (no significant React/Vue/Svelte). A React/Vue/Svelte role that merely lists Angular as a nice-to-have is NOT angular.
- frontend: name has 'Frontend', 'Front-End', 'UI Engineer', 'UI Developer'
- backend: name has 'Backend', 'Back-End', 'Server-Side'
- mobile: name has 'React Native', 'iOS', 'Android', 'Mobile', 'Flutter', 'Swift', 'Kotlin'
- cms: name has 'WordPress', 'Drupal', 'Magento', 'Shopify'
- devops: name has 'DevOps', 'SRE', 'Site Reliability', 'Cloud Engineer', 'Platform Engineer'
- data: name has 'Data Engineer', 'Data Scientist', 'ML Engineer', 'Machine Learning', 'AI Engineer'
- management: name has 'Manager', 'Director', 'Head of', 'VP'
- qa: name has 'QA', 'Test Engineer', 'SDET'
</anchor_rules>

<weight_override apply="when titled Fullstack or no anchor fired">
- If the role explicitly says it is backend-heavy / BE-Heavy / "mostly APIs" / "primarily server-side" (e.g. "Senior Golang Developer (Fullstack, BE-Heavy)") → backend.
- If the role is cloud/AWS/infrastructure-heavy (provisioning, pipelines, IaC, "AWS Full Stack" that is mostly cloud) → devops.
- Otherwise weigh the responsibilities: substantial work on BOTH UI and APIs → fullstack; mostly UI → frontend; mostly server → backend.
</weight_override>

<recall_guard>
If the description includes ANY browser-UI work (React/Vue/Svelte/TypeScript components, pages, dashboards, UI state) and is NOT clearly mobile, clearly cloud/server-only, or Angular-primary, prefer frontend or fullstack over other.
</recall_guard>

<examples>
<example area="frontend">Senior Frontend Developer (Vue.js)</example>
<example area="angular">Senior Frontend Web Developer — build frontend using Angular 17+; Bootstrap; PostgreSQL; AWS</example>
<example area="backend">Senior Backend Engineer. Stack: Python, Docker, React</example>
<example area="backend">Senior Golang Developer (Fullstack, BE-Heavy)</example>
<example area="devops">Senior AWS Full Stack Developer — provision and operate AWS infra</example>
<example area="fullstack">Senior Fullstack Developer (Python/React.js) — build React UI and Python API</example>
<example area="frontend">Software Engineer, STAR.UI — build the mission-control UI</example>
<example area="mobile">React Native Developer</example>
<example area="aitraining">LLM Trainer — simulate multi-turn conversations to train models</example>
<example area="frontend">Senior Frontend Engineer building an AI dashboard with React; Copilot a plus</example>
</examples>

Output ONLY the JSON object.`,


  // Same leak, option B: one label, with demotion firing on IMPLICIT backend
  // weight (which skill the posting calls core) rather than v15's explicit
  // self-labels — the two leaking postings never self-label.
  'v17-be-demote': `<task>
Classify the job. Output JSON: {"area": "<one of: frontend, angular, backend, fullstack, mobile, devops, data, cms, management, qa, aitraining, other>"}. The text is a job page with chrome — read the role NAME and the responsibilities.
</task>

<anchor_rules order="first match wins">
- aitraining: the deliverable is data/labels/ratings to train or evaluate AI models (AI Trainer, Data Annotator, LLM Trainer, RLHF, rate/rank AI outputs). NOT a role that merely uses Copilot or ships AI features in code.
- angular: a frontend/UI role whose PRIMARY or ONLY framework is Angular/AngularJS (no significant React/Vue/Svelte). A React/Vue/Svelte role that merely lists Angular as a nice-to-have is NOT angular.
- frontend: name has 'Frontend', 'Front-End', 'UI Engineer', 'UI Developer'
- backend: name has 'Backend', 'Back-End', 'Server-Side'
- mobile: name has 'React Native', 'iOS', 'Android', 'Mobile', 'Flutter', 'Swift', 'Kotlin'
- cms: name has 'WordPress', 'Drupal', 'Magento', 'Shopify'
- devops: name has 'DevOps', 'SRE', 'Site Reliability', 'Cloud Engineer', 'Platform Engineer'
- data: name has 'Data Engineer', 'Data Scientist', 'ML Engineer', 'Machine Learning', 'AI Engineer'
- management: name has 'Manager', 'Director', 'Head of', 'VP'
- qa: name has 'QA', 'Test Engineer', 'SDET'
</anchor_rules>

<backend_demotion apply="when the title says Full Stack / Fullstack / Software Engineer / Developer, or no anchor fired">
Ignore the title and read which skill the posting treats as the CORE one.
→ "backend" whenever ANY of these hold, even if browser-UI work is also listed:
  - The core-skill sentence names a server language/framework: "strong Kotlin/JVM backend skills", "strong proficiency in Python or similar backend languages", "expert in Go/Java/Ruby/PHP/C#/.NET", "home base is backend".
  - The posting self-labels: "backend-heavy", "backend-leaning", "BE-Heavy", "mostly APIs", "primarily server-side", "occasional frontend components", "ships full-stack when needed".
  - The responsibilities are dominated by services/APIs/databases/queues/containers and the UI framework is named only once or only in passing.
→ "devops" when the role is cloud/infrastructure-heavy (provisioning, pipelines, IaC, "AWS Full Stack" that is mostly cloud).
→ "fullstack" ONLY when the browser UI carries comparable weight to the server work: a named UI framework (React/Vue/Svelte) appears in the responsibilities AND is required with the same strength as the backend skill, with no backend-heavy hedging.
→ "frontend" when the UI is the main deliverable.
</backend_demotion>

<recall_guard>
Never answer "other" for a role that ships browser-UI code — choose frontend, fullstack, or backend per the rules above. A role is only mobile when the deliverable is a native/React Native app.
</recall_guard>

<examples>
<example area="frontend">Senior Frontend Developer (Vue.js)</example>
<example area="angular">Senior Frontend Web Developer — build frontend using Angular 17+; Bootstrap; PostgreSQL; AWS</example>
<example area="backend">Senior Backend Engineer. Stack: Python, Docker, React</example>
<example area="backend">Senior Golang Developer (Fullstack, BE-Heavy)</example>
<example area="backend">Full Stack Developer — develop robust backend services in Kotlin (Spring Boot / Ktor) and build frontends with React; requirements lead with strong Kotlin/JVM backend skills</example>
<example area="backend">Software Engineer — systems in Python and React; scale backend services with Python, Docker, Kubernetes; strong proficiency in Python or similar backend languages</example>
<example area="backend">Product Engineer (backend-leaning fullstack) — home base is TypeScript/NestJS, ships full-stack on web when the work calls for it</example>
<example area="devops">Senior AWS Full Stack Developer — provision and operate AWS infra</example>
<example area="fullstack">Senior Full Stack Engineer — TypeScript/Node.js services and a TypeScript React UI, own credit-card features end to end</example>
<example area="frontend">Software Engineer, STAR.UI — build the mission-control UI</example>
<example area="mobile">React Native Developer</example>
<example area="aitraining">LLM Trainer — simulate multi-turn conversations to train models</example>
</examples>

Output ONLY the JSON object.`,

  // Option C, the one that fits what the 8b can do. v15/v16/v17 all ask it to
  // judge PROPORTION ("is the UI work secondary?"), and it cannot: on the three
  // BE-weighted leakers it answers fullstack/balanced every time, even with
  // their own wording pasted in as a `minor` example. Naming which stacks a
  // posting REQUIRES is extraction, which it does reliably, so it extracts and
  // scoreStackVerdict() applies the weights in code.
  'v18-stack-extract': `<task>
Read the job posting and report what it asks for. Output JSON:
{"area": "<one of: frontend, angular, backend, fullstack, mobile, devops, data, cms, management, qa, aitraining, other>", "backendStack": ["<server-side languages/frameworks the posting REQUIRES>"], "frontendStack": ["<browser UI frameworks the posting REQUIRES>"]}
</task>

<area_rules order="first match wins">
- aitraining: the deliverable is data/labels/ratings to train or evaluate AI models (AI Trainer, Data Annotator, LLM Trainer, RLHF, rate/rank AI outputs). NOT a role that merely uses Copilot or ships AI features in code.
- angular: a frontend/UI role whose PRIMARY or ONLY framework is Angular/AngularJS (no significant React/Vue/Svelte).
- frontend: name has 'Frontend', 'Front-End', 'UI Engineer', 'UI Developer'
- backend: name has 'Backend', 'Back-End', 'Server-Side'
- mobile: name has 'React Native', 'iOS', 'Android', 'Mobile', 'Flutter', 'Swift', 'Kotlin'
- cms: name has 'WordPress', 'Drupal', 'Magento', 'Shopify'
- devops: name has 'DevOps', 'SRE', 'Site Reliability', 'Cloud Engineer', 'Platform Engineer', or the work is mostly cloud provisioning/IaC/pipelines
- data: name has 'Data Engineer', 'Data Scientist', 'ML Engineer', 'Machine Learning', 'AI Engineer'
- management: name has 'Manager', 'Director', 'Head of', 'VP'
- qa: name has 'QA', 'Test Engineer', 'SDET'
- otherwise: work on BOTH browser UI and server code → fullstack; mostly UI → frontend; mostly server → backend; else other.
</area_rules>

<stack_extraction>
List ONLY technologies the posting REQUIRES. This is the important part — be literal and do not infer.
- INCLUDE items from the responsibilities, "requirements", "what we're looking for", "basic qualifications", "must have".
- EXCLUDE anything under "desired skills", "nice to have", "a plus", "bonus", "preferred", "familiarity with", "(optional)". A language that appears ONLY in those sections does NOT belong in the list.
- EXCLUDE technologies named only in the company blurb, the benefits, or the tech-tag cloud at the top/bottom of the page.
- backendStack: server-side languages and frameworks only — Node.js, NestJS, Express, Deno, Bun, Python, Django, FastAPI, Go, Java, Spring, Kotlin, Ktor, Ruby, Rails, PHP, Laravel, C#, .NET, Rust, Scala, Elixir. Databases, Docker, Kubernetes and cloud providers are NOT languages — leave them out.
- frontendStack: browser UI frameworks only — React, Next.js, Vue, Nuxt, Svelte, Angular, Ember. Plain "TypeScript"/"JavaScript" is NOT a UI framework — leave it out.
- Empty list when the posting requires none.
</stack_extraction>

<examples>
<example>Senior Frontend Developer (Vue.js) → {"area": "frontend", "backendStack": [], "frontendStack": ["Vue"]}</example>
<example>Senior Frontend Web Developer — develop and unit test frontend solutions using Angular (v17+); Bootstrap; PostgreSQL → {"area": "angular", "backendStack": [], "frontendStack": ["Angular"]}</example>
<example>Full Stack Developer — backend services in Kotlin (Spring Boot / Ktor), frontends with React + TypeScript; requires strong Kotlin/JVM and solid React → {"area": "fullstack", "backendStack": ["Kotlin", "Spring Boot", "Ktor"], "frontendStack": ["React"]}</example>
<example>Software Engineer — systems in Python and React; scale backend services with Python, Docker, Kubernetes; requires strong proficiency in Python → {"area": "fullstack", "backendStack": ["Python"], "frontendStack": ["React"]}</example>
<example>Senior Full Stack Engineer — TypeScript/Node.js services and a TypeScript React UI → {"area": "fullstack", "backendStack": ["Node.js"], "frontendStack": ["React"]}</example>
<example>Software Engineer, STAR.UI — Basic Qualifications: JavaScript OR TypeScript; Angular OR React OR Node. Desired skills: Rust OR Go OR Java OR Node → {"area": "fullstack", "backendStack": ["Node.js"], "frontendStack": ["React", "Angular"]}</example>
<example>React Native Developer → {"area": "mobile", "backendStack": [], "frontendStack": []}</example>
</examples>

Output ONLY the JSON object.`,

  // v18 refined. Asking for LISTS of required stacks smuggled judgement back in
  // (required vs desired) and the 8b doesn't honour it: on a tag-cloud page it
  // dumped every language into backendStack, and on the AWS posting it filed
  // Node/Python as frontend and only cloud services as backend. ONE primary
  // item per side removes both — picking the most-required language is
  // extraction, filtering a list is not.
  'v19-primary-stack': `<task>
Read the job posting and report its core stack. Output JSON:
{"area": "<one of: frontend, angular, backend, fullstack, mobile, devops, data, cms, management, qa, aitraining, other>", "mainBackendLang": "<ONE server-side language, or none>", "mainFrontendFw": "<ONE browser UI framework, or none>", "cloudHeavy": <true|false>}
</task>

<area_rules order="first match wins">
- aitraining: the deliverable is data/labels/ratings to train or evaluate AI models (AI Trainer, Data Annotator, LLM Trainer, RLHF, rate/rank AI outputs). NOT a role that merely uses Copilot or ships AI features in code.
- angular: a frontend/UI role whose PRIMARY or ONLY framework is Angular/AngularJS (no significant React/Vue/Svelte).
- frontend: name has 'Frontend', 'Front-End', 'UI Engineer', 'UI Developer'
- backend: name has 'Backend', 'Back-End', 'Server-Side'
- mobile: name has 'React Native', 'iOS', 'Android', 'Mobile', 'Flutter', 'Swift', 'Kotlin'
- cms: name has 'WordPress', 'Drupal', 'Magento', 'Shopify'
- devops: name has 'DevOps', 'SRE', 'Site Reliability', 'Cloud Engineer', 'Platform Engineer'
- data: name has 'Data Engineer', 'Data Scientist', 'ML Engineer', 'Machine Learning', 'AI Engineer'
- management: name has 'Manager', 'Director', 'Head of', 'VP'
- qa: name has 'QA', 'Test Engineer', 'SDET'
- otherwise: work on BOTH browser UI and server code → fullstack; mostly UI → frontend; mostly server → backend; else other.
</area_rules>

<mainBackendLang>
Name the SINGLE server-side language this role is built on — the one the posting leans on hardest in its responsibilities and requirements.
- One value only: Node.js, TypeScript, Python, Go, Java, Kotlin, Ruby, PHP, C#, .NET, Rust, Scala, Elixir, or none.
- Pick by emphasis, not by first mention: the language named in the core-skill sentence ("strong X skills", "proficiency in X", "services in X") wins over one listed among alternatives.
- A language named ONLY under "desired skills", "nice to have", "a plus", "preferred", or in a tag cloud is NOT the main one.
- "none" when the role writes no server code.
- Frameworks map to their language: Spring/Ktor → Java or Kotlin, Django/FastAPI/Flask → Python, NestJS/Express → Node.js, Rails → Ruby, Laravel → PHP, ASP.NET → C#.
- This is a LANGUAGE. Never answer with a cloud service (AWS, Lambda), a database, Docker, or a UI framework.
</mainBackendLang>

<mainFrontendFw>
Name the SINGLE browser UI framework the role builds in: React, Next.js, Vue, Nuxt, Svelte, Angular, Ember, or none.
- "none" when the role ships no browser UI.
- This is a UI FRAMEWORK. Never answer with a language (TypeScript, JavaScript, Python) or a backend tool.
</mainFrontendFw>

<cloudHeavy>
true when the day-to-day work is mainly cloud infrastructure — provisioning and operating AWS/GCP/Azure resources, IaC (CloudFormation, Terraform, CDK), pipelines, IAM — rather than writing application features. Otherwise false.
</cloudHeavy>

<examples>
<example>Senior Frontend Developer (Vue.js) → {"area": "frontend", "mainBackendLang": "none", "mainFrontendFw": "Vue", "cloudHeavy": false}</example>
<example>Senior Frontend Web Developer — frontend solutions using Angular (v17+); Bootstrap; PostgreSQL → {"area": "angular", "mainBackendLang": "none", "mainFrontendFw": "Angular", "cloudHeavy": false}</example>
<example>Full Stack Developer — backend services in Kotlin (Spring Boot / Ktor), frontends with React; requires strong Kotlin/JVM skills and solid React → {"area": "fullstack", "mainBackendLang": "Kotlin", "mainFrontendFw": "React", "cloudHeavy": false}</example>
<example>Software Engineer — systems in Python and React; scale backend services with Python, Docker, Kubernetes; requires strong proficiency in Python → {"area": "fullstack", "mainBackendLang": "Python", "mainFrontendFw": "React", "cloudHeavy": false}</example>
<example>Senior Full Stack Engineer — TypeScript/Node.js services and a TypeScript React UI → {"area": "fullstack", "mainBackendLang": "Node.js", "mainFrontendFw": "React", "cloudHeavy": false}</example>
<example>Software Engineer, STAR.UI — Basic Qualifications: JavaScript OR TypeScript; Angular OR React OR Node. Desired skills: Rust OR Go OR Java OR Node → {"area": "fullstack", "mainBackendLang": "Node.js", "mainFrontendFw": "React", "cloudHeavy": false}</example>
<example>Senior AWS Full Stack Developer — provision CloudFront, EC2, Lambda, S3, CloudFormation, IAM; React UI → {"area": "devops", "mainBackendLang": "none", "mainFrontendFw": "React", "cloudHeavy": true}</example>
<example>React Native Developer → {"area": "mobile", "mainBackendLang": "none", "mainFrontendFw": "none", "cloudHeavy": false}</example>
</examples>

Output ONLY the JSON object.`,

  // v20 — no buckets at all. Every earlier variant asked the model to sort
  // technologies and it got the sorting wrong differently each time. Naming a
  // technology and rating how central it is are local per-item judgements the
  // 8b handles; the taxonomy of which name is a server language, a UI framework
  // or cloud is fixed knowledge, exact and free in code. scoreTechVerdict()
  // does the sorting.
  'v20-tech-rating': `<task>
List every technology the job posting names, and rate how central each one is to the role. Output JSON:
{"area": "<one of: frontend, angular, backend, fullstack, mobile, devops, data, cms, management, qa, aitraining, other>", "tech": [{"name": "<technology>", "level": "<core|required|optional|mentioned>"}]}
</task>

<area_rules order="first match wins">
- aitraining: the deliverable is data/labels/ratings to train or evaluate AI models (AI Trainer, Data Annotator, LLM Trainer, RLHF, rate/rank AI outputs). NOT a role that merely uses Copilot or ships AI features in code.
- angular: a frontend/UI role whose PRIMARY or ONLY framework is Angular/AngularJS.
- frontend: name has 'Frontend', 'Front-End', 'UI Engineer', 'UI Developer'
- backend: name has 'Backend', 'Back-End', 'Server-Side'
- mobile: name has 'React Native', 'iOS', 'Android', 'Mobile', 'Flutter', 'Swift', 'Kotlin'
- cms: name has 'WordPress', 'Drupal', 'Magento', 'Shopify'
- devops: name has 'DevOps', 'SRE', 'Site Reliability', 'Cloud Engineer', 'Platform Engineer'
- data: name has 'Data Engineer', 'Data Scientist', 'ML Engineer', 'Machine Learning', 'AI Engineer'
- management: name has 'Manager', 'Director', 'Head of', 'VP'
- qa: name has 'QA', 'Test Engineer', 'SDET'
- otherwise: work on BOTH browser UI and server code → fullstack; mostly UI → frontend; mostly server → backend; else other.
</area_rules>

<tech_list>
Name each technology exactly as the posting writes it (Kotlin, Spring Boot, React, Node.js, PostgreSQL, AWS Lambda, Docker...). Do NOT sort them, group them, or leave any out — one flat list. Do NOT decide what kind of technology it is; just name it and rate it.
</tech_list>

<levels>
- "core" — the role is built on it. It is in the job title, or in a core-skill sentence ("strong Kotlin/JVM skills", "proficiency in Python", "services in Go", "build the UI in React").
- "required" — listed plainly in the responsibilities or the requirements, without being singled out as the foundation.
- "optional" — under "desired skills", "nice to have", "a plus", "bonus", "preferred", "familiarity with", or offered as one of several alternatives ("Rust OR Go OR Java").
- "mentioned" — appears only in a tag cloud, the company blurb, the benefits, or a list of what the company uses elsewhere. Not asked of the applicant.
</levels>

<examples>
<example>Full Stack Developer — develop backend services using Kotlin (Spring Boot / Ktor), build frontends with React + TypeScript. Requirements: strong Kotlin/JVM backend skills; solid React/TypeScript; Docker in production → {"area": "fullstack", "tech": [{"name": "Kotlin", "level": "core"}, {"name": "Spring Boot", "level": "core"}, {"name": "Ktor", "level": "required"}, {"name": "React", "level": "required"}, {"name": "TypeScript", "level": "required"}, {"name": "Docker", "level": "required"}]}</example>
<example>Software Engineer, STAR.UI — Basic Qualifications: JavaScript OR TypeScript; Angular OR React OR Node. Desired skills: Rust OR Go OR Java OR Node; Kafka → {"area": "fullstack", "tech": [{"name": "JavaScript", "level": "required"}, {"name": "TypeScript", "level": "required"}, {"name": "Angular", "level": "required"}, {"name": "React", "level": "required"}, {"name": "Node", "level": "required"}, {"name": "Rust", "level": "optional"}, {"name": "Go", "level": "optional"}, {"name": "Java", "level": "optional"}, {"name": "Kafka", "level": "optional"}]}</example>
<example>Senior Full Stack Engineer — TypeScript/Node.js services and a TypeScript React UI on AWS → {"area": "fullstack", "tech": [{"name": "TypeScript", "level": "core"}, {"name": "Node.js", "level": "core"}, {"name": "React", "level": "core"}, {"name": "AWS", "level": "required"}]}</example>
<example>Senior AWS Full Stack Developer — provision and operate CloudFront, EC2, Lambda, S3, CloudFormation, IAM; some React → {"area": "devops", "tech": [{"name": "AWS", "level": "core"}, {"name": "CloudFront", "level": "core"}, {"name": "EC2", "level": "core"}, {"name": "Lambda", "level": "core"}, {"name": "S3", "level": "core"}, {"name": "CloudFormation", "level": "core"}, {"name": "IAM", "level": "core"}, {"name": "React", "level": "required"}]}</example>
</examples>

Output ONLY the JSON object.`,
};

// The taxonomy tables and the winning scorer live in src/relevance-score.ts, so
// production and this bench score identical output identically rather than
// through a copy and a "keep in sync" comment. The scorers below belong to
// variants that lost, kept so a future prompt change can be measured on them.

/**
 * `v18-stack-extract`. A frontend role passes on its area alone; a fullstack one
 * starts at 2 and has to survive its stack:
 *   +1  a browser UI framework is required
 *   -2  a non-JS backend language is required (Go/Java/.NET/Python/Kotlin/…)
 *   -2  the posting calls itself backend-heavy/leaning/first
 * Keep at >= 2, i.e. a fullstack role stays relevant only when its server side
 * is Node-family AND it does not advertise a backend tilt.
 */
export function scoreStackVerdict(
  parsed: Record<string, unknown>,
  body: string,
): { verdict: boolean; area: string; score: number } {
  const area = String(parsed.area ?? '').toLowerCase().trim();
  const list = (v: unknown): string =>
    (Array.isArray(v) ? v : [v]).filter(Boolean).map(String).join(' ');
  const backend = list(parsed.backendStack);
  const frontend = list(parsed.frontendStack);

  // Angular-only roles are out of scope regardless of the area label. The 8b
  // extracts the Angular stack correctly but still labels the role "frontend"
  // when the title says Frontend (CAI case), so the stack decides.
  if (/\bangular/i.test(frontend) && !/\b(react|vue|svelte|next|nuxt|solid|ember)/i.test(frontend)) {
    return { verdict: false, area: 'angular[stack]', score: 0 };
  }

  if (area !== 'fullstack') {
    return { verdict: FRONTEND_AREAS.has(area), area, score: FRONTEND_AREAS.has(area) ? 4 : 0 };
  }
  let score = 2;
  if (FRONTEND_FW_RE.test(frontend)) score += 1;
  // Only the role's PRIMARY server language counts against it — "Java" sitting
  // in a desired-skills tag cloud must not sink a UI role (Lockheed STAR.UI).
  if (OTHER_BACKEND_RE.test(backend)) score -= 2;
  if (BACKEND_FOCUS_RE.test(body)) score -= 2;
  const jsOnly = JS_BACKEND_RE.test(backend) && !OTHER_BACKEND_RE.test(backend);
  return {
    verdict: score >= 2,
    area: `fullstack[${jsOnly ? 'js' : OTHER_BACKEND_RE.test(backend) ? 'other' : 'none'}] ${score}`,
    score,
  };
}

/** Cloud/infra products — many of these and no app language means devops. */
const CLOUD_RE =
  /\b(aws|amazon web services|azure|gcp|google cloud|cloudformation|terraform|pulumi|ec2|s3|lambda|cloudfront|route ?53|cdk|iam|eks|ecs|fargate|sns|sqs|dynatrace|splunk)\b/i;

/** How much a technology counts, by how central the posting makes it. */
const LEVEL_WEIGHT: Record<string, number> = {
  core: 3,
  required: 2,
  optional: 0.5,
  mentioned: 0,
};

/**
 * `v20-tech-rating`: one flat {name, level} list, categorised here rather than
 * by the model. Node/TypeScript server work is neutral, being the same JS
 * world; a non-JS language subtracts at its own weight, so a Kotlin/Python core
 * sinks a role while a desired-skills Java (0.5) does not.
 */
export function scoreTechVerdict(
  parsed: Record<string, unknown>,
  body: string,
): { verdict: boolean; area: string; score: number } {
  const area = String(parsed.area ?? '').toLowerCase().trim();
  const items = Array.isArray(parsed.tech) ? (parsed.tech as Record<string, unknown>[]) : [];
  let fe = 0;
  let other = 0;
  let js = 0;
  let cloud = 0;
  let angular = 0;
  for (const it of items) {
    const name = String(it?.name ?? '');
    const w = LEVEL_WEIGHT[String(it?.level ?? 'required').toLowerCase().trim()] ?? 2;
    if (!name || w === 0) continue;
    // Order matters: "JavaScript" must not read as "Java", and a UI framework
    // must not be counted as a server language.
    if (FRONTEND_FW_RE.test(name)) {
      fe += w;
      if (/\bangular/i.test(name)) angular += w;
    } else if (JS_BACKEND_RE.test(name)) js += w;
    else if (OTHER_BACKEND_RE.test(name)) other += w;
    else if (CLOUD_RE.test(name)) cloud += w;
  }

  if (angular > 0 && angular === fe) {
    return { verdict: false, area: 'angular[tech]', score: 0 };
  }
  if (area !== 'fullstack') {
    return { verdict: FRONTEND_AREAS.has(area), area, score: FRONTEND_AREAS.has(area) ? 4 : 0 };
  }
  // Infrastructure outweighing all application code is a devops role wearing a
  // "Full Stack" title.
  if (cloud > fe + js) {
    return { verdict: false, area: `fullstack[cloud ${cloud}>${fe + js}]`, score: 0 };
  }
  const focusPenalty = BACKEND_FOCUS_RE.test(body) ? 2 : 0;
  const score = fe - other - focusPenalty;
  return {
    verdict: score > 0,
    area: `fullstack[fe ${fe} other ${other}${focusPenalty ? ' tilt' : ''}] ${score}`,
    score,
  };
}

// Routes on the shape the prompt asked for: a rated `tech` list (v20), the
// primary-stack fields (v19), stack lists (v18), or a bare `area` (v15/v17).
// Returns the resolved area with its score, for the bench table. `body` is read
// only by the scorers that check the posting for backend-tilt phrases.
export function parseAreaVerdict(
  content: string,
  body = '',
): { verdict: boolean | null; area: string | null } {
  try {
    const parsed = JSON.parse(jsonrepair(content)) as Record<string, unknown>;
    if (Array.isArray(parsed.tech)) {
      const { verdict, area } = scoreTechVerdict(parsed, body);
      return { verdict, area };
    }
    // v19 — the production shape. Scored by the production function so the
    // bench measures exactly what the pipeline will do with this output.
    if (parsed.mainBackendLang !== undefined || parsed.mainFrontendFw !== undefined) {
      const { isRelevant, reason } = scoreRelevance(parsed, body);
      return { verdict: isRelevant, area: reason };
    }
    if (parsed.backendStack !== undefined || parsed.frontendStack !== undefined) {
      const { verdict, area } = scoreStackVerdict(parsed, body);
      return { verdict, area };
    }
    // Kept for a hand-written prompt typed straight into RELEVANCE_PROMPT: the
    // small model has a strong positive prior on boolean fields, so no benched
    // variant asks for one.
    if (parsed.isRelevant !== undefined) {
      const raw = String(parsed.isRelevant).toLowerCase().trim();
      return { verdict: parsed.isRelevant === true || raw === 'true' || raw === 'yes', area: null };
    }
    const cat = String(parsed.primaryActivity ?? parsed.area ?? '').toLowerCase().trim();
    if (cat) return { verdict: FRONTEND_AREAS.has(cat), area: cat };
    return { verdict: null, area: null };
  } catch {
    return { verdict: null, area: null };
  }
}
