import { describe, it, expect } from 'vitest';
import { computeSimhash, hammingDistance } from '#src/simhash.js';
import { config } from '../src/config.js';
// ── Real job descriptions fetched from LinkedIn via Opera/CDP ─────────────────
//
// 4417130551 and 4417123619 are the same Jobgether posting for different countries.
// 4417778111 is a completely different role (Turing AI evaluator).

const TITLE_GAME_DEV = 'Front-End Game Developer';

// linkedin.com/jobs/view/4417130551 — posted for Germany
const DESC_GAME_DEV_DE = `This position is posted by Jobgether on behalf of a partner company. We are currently looking for a Front-End Game Developer in Germany.

This role is centered on building high-quality, production-ready HTML5 slot games that reach millions of players worldwide. You will take full ownership of front-end game implementation, transforming detailed game design, mathematics, art, and audio assets into smooth, interactive gameplay experiences. Working within a modern game framework environment, you will focus on performance, responsiveness, and gameplay integrity across mobile and desktop platforms. The environment is highly autonomous and remote-first, giving you the freedom to manage your workflow while collaborating with global teams. You will work closely with designers, QA specialists, mathematicians, and backend engineers to ensure seamless integration and polished delivery. This is a hands-on development role where technical precision and creativity directly shape engaging gaming experiences.

Accountabilities
Develop full front-end implementation of HTML5 slot games based on provided math models, design documentation, and assets
Build and maintain game logic, state systems, transitions, and feature flows across gameplay experiences
Integrate UI elements, animations, sound, and visual assets into interactive game environments
Implement core mechanics such as reel behavior, bonus features, and gameplay systems
Ensure responsive performance across mobile and desktop devices with consistent user experience
Optimize game performance, including FPS, memory usage, loading speed, and rendering efficiency
Debug issues and support QA teams throughout development, testing, and release cycles
Collaborate with cross-functional teams including designers, mathematicians, QA, and backend developers
Deliver stable, production-ready game builds aligned with technical and product requirements

Requirements
3+ years of experience in front-end development or game development
Strong proficiency in JavaScript and/or TypeScript
Solid experience in HTML5 game development
Hands-on experience with PixiJS or similar rendering frameworks
Understanding of WebGL concepts and performance optimization techniques
Experience implementing game logic, UI systems, and animations in interactive applications
Strong ability to work with complex state management and feature-driven game flows
Experience developing responsive layouts for both mobile and desktop environments
Strong debugging, problem-solving, and performance optimization skills
Ability to work independently on full game modules with minimal supervision

Benefits
Fully remote work from anywhere in the world
Flexible working hours to support individual schedules and productivity styles
Contract-based collaboration with clearly defined project scope and milestones
Opportunity to work on globally recognized gaming projects with major industry partners
Supportive, trust-based, and autonomy-driven work culture
Collaborative environment with experienced professionals across game development disciplines`;

// linkedin.com/jobs/view/4417123619 — same posting, France instead of Germany
const DESC_GAME_DEV_FR = DESC_GAME_DEV_DE.replace('in Germany', 'in France');

// linkedin.com/jobs/view/4417778111 — different role entirely
const TITLE_TURING = 'Remote Senior JavaScript/React Engineer – AI Training (US-based)';
const DESC_TURING = `About Us: Based in San Francisco, California, Turing is the world's leading research accelerator for frontier AI labs and a trusted partner for global enterprises deploying advanced AI systems.

Project Overview: As a Software Engineering evaluator, you will create cutting-edge datasets for training, benchmarking, and advancing large language models, collaborating closely with researchers. This includes curating code examples, providing precise solutions, and making corrections in Python, C/C++, Rust, Go, Java, and JavaScript including ReactJS with particular emphasis on systems-level code, performance-critical applications, and infrastructure. You will evaluate and refine AI-generated code for efficiency, scalability, and reliability, and work with cross-functional teams to enhance enterprise-level AI-driven coding solutions.

What Does a Typical Day Look Like: Work on AI model training initiatives by curating code examples, building solutions, and correcting code in Python, C/C++, Rust, Go, Java, and JavaScript including ReactJS. Evaluate and refine AI-generated code with an emphasis on systems-level correctness, performance, and reliability. Collaborate with cross-functional teams to enhance AI-driven coding solutions against industry performance benchmarks. Build agents that can verify the quality of systems-level and infrastructure code and identify error patterns.

Required Skills: Several years of software engineering experience 3 years or more. Strong expertise in systems programming, infrastructure, or backend development using languages like Python, C/C++, Rust, and Go. Experience building and deploying scalable, production-grade software using modern languages and tools. Deep understanding of software architecture, design, development, debugging, and code quality review assessment. Excellent oral and written communication skills for clear, structured evaluation rationales.

Engagement Details: Commitment flexible engagement minimum 10 hrs/week up to 40 hrs/week. Type Contractor no medical paid leave. Duration 1 month potential extensions based on performance. Location Candidates must be based in the United States.`;

// ── Synthetic near-duplicates for threshold testing ───────────────────────────
//
// Simulates the same job description copied verbatim to two boards with only
// a title-line and call-to-action change (the minimum realistic variation).

const JOB_REPOST_A = `Senior Frontend Engineer - Remote
We are looking for a Senior Frontend Engineer to join our product team. You will build and maintain our React-based web application, collaborate closely with designers and backend engineers, and drive technical decisions for the frontend. Design and implement reusable React components and state management patterns. Optimize application performance and Core Web Vitals. Conduct code reviews and mentor junior engineers. Work with the product team to translate designs into accessible, responsive UIs. Write and maintain automated tests using Jest and React Testing Library. 4+ years of professional experience with React. Strong understanding of TypeScript, CSS-in-JS, and modern build tooling. Experience with REST and GraphQL APIs. Familiarity with CI/CD pipelines and cloud deployments. Excellent communication skills in a remote-first environment. We offer competitive salary, equity, full remote flexibility, and generous PTO. Apply via our careers portal.`;

// Same job on another board: title gets one extra word, last line differs by one word.
const JOB_REPOST_B = `Senior Frontend Engineer - Remote (Jobgether)
We are looking for a Senior Frontend Engineer to join our product team. You will build and maintain our React-based web application, collaborate closely with designers and backend engineers, and drive technical decisions for the frontend. Design and implement reusable React components and state management patterns. Optimize application performance and Core Web Vitals. Conduct code reviews and mentor junior engineers. Work with the product team to translate designs into accessible, responsive UIs. Write and maintain automated tests using Jest and React Testing Library. 4+ years of professional experience with React. Strong understanding of TypeScript, CSS-in-JS, and modern build tooling. Experience with REST and GraphQL APIs. Familiarity with CI/CD pipelines and cloud deployments. Excellent communication skills in a remote-first environment. We offer competitive salary, equity, full remote flexibility, and generous PTO. Apply via our jobs portal.`;

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('computeSimhash', () => {
  it('returns a 32-character hex string', () => {
    expect(computeSimhash(DESC_GAME_DEV_DE)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('is deterministic - same input always yields same hash', () => {
    const h = computeSimhash(DESC_GAME_DEV_DE);
    expect(computeSimhash(DESC_GAME_DEV_DE)).toBe(h);
  });

  it('does not throw on empty input', () => {
    expect(() => computeSimhash('')).not.toThrow();
  });

  // Four salted FNV-1a lanes shared their low bits: bit 0 was one bit counted four times.
  it('gives every bit of a print a value of its own', () => {
    const prints = Array.from({ length: 400 }, (_, i) => BigInt(`0x${computeSimhash(`word${i}`)}`));
    const bits = prints.map((p) =>
      Array.from({ length: 128 }, (_, i) => Number((p >> BigInt(i)) & 1n)),
    );
    const tied: string[] = [];
    for (let a = 0; a < 128; a++)
      for (let b = a + 1; b < 128; b++) {
        const agree = bits.filter((print) => print[a] === print[b]).length / bits.length;
        if (agree < 0.1 || agree > 0.9) tied.push(`${a}/${b}`);
      }
    expect(tied).toEqual([]);
  });
});

describe('hammingDistance', () => {
  it('returns 0 for identical hashes', () => {
    const h = computeSimhash(DESC_GAME_DEV_DE);
    expect(hammingDistance(h, h)).toBe(0);
  });

  it('returns 128 for inputs of wrong length', () => {
    expect(hammingDistance('aabbccddaabbccdd', 'aabbccddaabbccddaabbccddaabbccdd')).toBe(128);
  });

  it('returns a value in [0, 128]', () => {
    const dist = hammingDistance(computeSimhash(DESC_GAME_DEV_DE), computeSimhash(DESC_TURING));
    expect(dist).toBeGreaterThanOrEqual(0);
    expect(dist).toBeLessThanOrEqual(128);
  });
});

describe('near-duplicate detection', () => {
  it('synthetic repost: same body, different header/footer -> a duplicate', () => {
    const dist = hammingDistance(computeSimhash(JOB_REPOST_A), computeSimhash(JOB_REPOST_B));
    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('identical text -> distance 0', () => {
    const h = computeSimhash(JOB_REPOST_A);
    expect(hammingDistance(h, h)).toBe(0);
  });
});

// ── Board chrome: the same posting, re-typeset ────────────────────────────────
//
// startup.jobs/react-engineer-xcharts-mui-10076491 and
// euremotejobs.com/job/react-engineer-xcharts/ were the same MUI posting,
// emailed twice at distance 12. Every difference between them was cosmetic,
// and each class below is one of those differences in miniature.

const POSTING_PLAIN = `Details of the Role
We're hiring an engineer for the charts team. It's a remote role and you'll own
the front-end implementation. The company MUI's story began in 2014 with
Material UI, Google's Material Design implementation in React. Read more on the
careers page. Type of work: Full-time (contractor or employee depending on
circumstances). Who we're looking for Expertise in the modern JavaScript
ecosystem. You've shipped production code and don't shy away from a large
codebase. Benefits and compensation We offer competitive compensation
commensurate with your experience level and the role's expectations.`;

const POSTING_RETYPESET = POSTING_PLAIN.replace(/'/g, '’')
  .replace('Details of the Role', 'DETAILS OF THE ROLE')
  .replace('Who we’re looking for', 'WHO WE’RE LOOKING FOR')
  .replace('Benefits and compensation', 'BENEFITS AND COMPENSATION')
  .replace('careers page', 'careers https://mui.com/careers/#perks-and-benefits page');

describe('cosmetic board chrome (the MUI xCharts double-send)', () => {
  it('curly apostrophes, shouted headings and inlined hrefs stay under threshold', () => {
    const dist = hammingDistance(computeSimhash(POSTING_PLAIN), computeSimhash(POSTING_RETYPESET));
    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it.each([
    ['curly apostrophes', (t: string) => t.replace(/'/g, '’')],
    ['shouted headings', (t: string) => t.toUpperCase()],
    ['trailing punctuation', (t: string) => t.replace(/[.,:()]/g, '')],
  ])('%s alone do not move the fingerprint', (_label, retypeset) => {
    expect(computeSimhash(retypeset(POSTING_PLAIN))).toBe(computeSimhash(POSTING_PLAIN));
  });
});

// Replaces the first n words of text with unique dummy tokens.
function replaceWords(text: string, n: number): string {
  const words = text.split(/\s+/);
  for (let i = 0; i < n && i < words.length; i++) words[i] = `REPLACED${i}`;
  return words.join(' ');
}

describe('real LinkedIn jobs - measured distances', () => {
  it('identical posting (same URL scraped twice) -> distance 0', () => {
    const h = computeSimhash(`${TITLE_GAME_DEV}\n${DESC_GAME_DEV_DE}`);
    expect(hammingDistance(h, h)).toBe(0);
  });

  it('same game-dev role, Germany vs France (1 word differs) -> a duplicate', () => {
    const dist = hammingDistance(
      computeSimhash(`${TITLE_GAME_DEV}\n${DESC_GAME_DEV_DE}`),
      computeSimhash(`${TITLE_GAME_DEV}\n${DESC_GAME_DEV_FR}`),
    );
    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('game-dev role vs Turing AI evaluator (completely different) -> not a duplicate', () => {
    const dist = hammingDistance(
      computeSimhash(`${TITLE_GAME_DEV}\n${DESC_GAME_DEV_DE}`),
      computeSimhash(`${TITLE_TURING}\n${DESC_TURING}`),
    );
    expect(dist).toBeGreaterThan(config.simhashThreshold);
  });
});

// How many replaced words push a print past the threshold. The base is 401 words, 237 of them
// distinct. Measured: 5 words -> 4 bits, 10 -> 7, 24 -> 14, 30 -> 19, 40 -> 24.
describe('threshold sensitivity - words changed vs Hamming distance', () => {
  const base = `${TITLE_GAME_DEV}\n${DESC_GAME_DEV_DE}`;

  it('2 words changed -> still a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 2)));
    console.log({ dist2: dist });

    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('5 words changed -> still a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 5)));
    console.log({ dist5: dist });

    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('7 words changed -> still a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 7)));
    console.log({ dist7: dist });

    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('9 words changed -> still a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 9)));
    console.log({ dist9: dist });

    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('10 words changed -> still a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 10)));
    console.log({ dist10: dist });

    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('24 words changed -> still a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 24)));
    console.log({ dist24: dist });

    expect(dist).toBeLessThanOrEqual(config.simhashThreshold);
  });

  it('30 words changed -> no longer a duplicate', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 30)));
    console.log({ dist30: dist });

    expect(dist).toBeGreaterThan(config.simhashThreshold);
  });

  it('40 words changed -> clearly different', () => {
    const dist = hammingDistance(computeSimhash(base), computeSimhash(replaceWords(base, 40)));
    console.log({ dist40: dist });

    expect(dist).toBeGreaterThan(config.simhashThreshold);
  });
});
