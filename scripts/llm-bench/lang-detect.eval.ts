/**
 * Evalite bench: language detection — a MODEL shootout (variants are models, not
 * prompts) over a 15-case corpus. Mirrors the V3 prompt that lived in
 * src/ollama.ts before franc replaced it; use it to check whether a candidate
 * model matches or beats franc's 14/15 on the same corpus.
 *
 *   EVAL_MODELS=granite4.1:3b,granite4.1:8b pnpm exec evalite run lang-detect
 *   EVAL_XML=1 EVAL_MODELS=granite4.1:8b pnpm exec evalite run lang-detect   # XML prompt
 *
 * With no EVAL_MODELS it benches the single OLLAMA_MODEL. Output: {"language": "<name>"}.
 */
import { jsonrepair } from 'jsonrepair';
import { evalite } from 'evalite';
import { llmChat } from './llm-client.js';
import { model, numCtx, makeProgress, resolveProvider } from './eval-harness.js';

const SYSTEM_PROMPT = `Identify the primary natural language of the prose in the text below. Ignore brand names, product names, and tech terms (React, Java, AI, Cloud, IoT, JavaScript, etc.) — focus on connector words, articles, and verb endings.

Reply with JSON: {"language": "<name in lowercase>"}

Possible values: english, russian, italian, spanish, french, german, portuguese, polish, dutch, chinese, japanese, other.

Examples:
"Questa posizione è in una azienda di consulenza che..." → {"language": "italian"}
"We are hiring a Software Engineer..." → {"language": "english"}
"Nuestro objetivo es..." → {"language": "spanish"}
"Ищем разработчика..." → {"language": "russian"}
"Nous recherchons un développeur..." → {"language": "french"}
"Wir suchen einen Entwickler..." → {"language": "german"}

Return ONLY the JSON.`;

const SYSTEM_PROMPT_XML = `<task>
Identify the primary natural language of the PROSE in the text below.
</task>

<rules>
- Ignore brand names, product names, and tech terms (React, Java, AI, Cloud, IoT, JavaScript, etc.).
- Focus on connector words, articles, and verb endings.
- Possible values: english, russian, italian, spanish, french, german, portuguese, polish, dutch, chinese, japanese, other.
</rules>

<output_format>
Reply with JSON only: {"language": "<name in lowercase>"}
</output_format>

<examples>
<example language="italian">Questa posizione è in una azienda di consulenza che...</example>
<example language="english">We are hiring a Software Engineer...</example>
<example language="spanish">Nuestro objetivo es...</example>
<example language="russian">Ищем разработчика...</example>
<example language="french">Nous recherchons un développeur...</example>
<example language="german">Wir suchen einen Entwickler...</example>
</examples>`;

const useXml = process.env.EVAL_XML === '1' || process.env.EVAL_XML === 'true';
const ACTIVE_LANG_PROMPT = useXml ? SYSTEM_PROMPT_XML : SYSTEM_PROMPT;
const models = (process.env.EVAL_MODELS ?? model).split(',').map((m) => m.trim()).filter(Boolean);

interface LangCase { name: string; text: string; expected: string }

const cases: LangCase[] = [
  { name: 'Italian-BIP', expected: 'italian',
    text: `About the jobQuesta posizione è in BIP, multinazionale della consulenza che con il suo centro d'eccellenza xTech guida la trasformazione digitale attraverso tecnologie dirompenti come AI, Cloud e IoT. BIP ricerca un/una Full-Stack Developer da inserire in progetti innovativi per grandi multinazionali. Svilupperai soluzioni tailor-made utilizzando Java, Spring Boot e framework moderni come Angular o React.` },
  { name: 'English-Zara', expected: 'english',
    text: `About the jobJob Title: Software Engineer (Zara) Job Type: Full-time Location: Remote (Must overlap PST timezone at least 6-8 hours) The Role This is a high-ownership fullstack role where you'll contribute across the entire product. You'll work with React, TypeScript, Node, and Postgres.` },
  { name: 'English-BairesDev-chrome', expected: 'english',
    text: `BairesDevJavascript Developer - Remote Work Sofia City, Bulgaria · 6 days ago · 12 people clicked applyPromoted by hirer · Responses managed off LinkedInRemoteFull-timeApplySaveUse AI to assess how you fit Get AI-powered advice on this job Show match detailsTailor my resumeHelp me stand outAbout the job` },
  { name: 'Italian-very-tech-heavy', expected: 'italian',
    text: `Sviluppatore React Next.js TypeScript Node.js MongoDB Docker Kubernetes AWS GraphQL REST API. Esperienza con CI/CD, Git, Agile, Scrum. Conoscenza di Webpack, Babel, npm. Lavoro da remoto in Italia, partita IVA.` },
  { name: 'Russian-mixed-English', expected: 'russian',
    text: `Senior Frontend Developer. Ищем опытного frontend разработчика с глубоким знанием React, TypeScript, Next.js. Опыт работы с GraphQL и REST API обязателен. Команда находится в Москве, но мы открыты к удалённой работе.` },
  { name: 'Portuguese-tech', expected: 'portuguese',
    text: `Estamos contratando um desenvolvedor frontend sênior com experiência em React e TypeScript para se juntar à nossa equipe distribuída no Brasil. Conhecimento em Next.js é um diferencial.` },
  { name: 'Polish-tech', expected: 'polish',
    text: `Poszukujemy doświadczonego programisty frontend z dobrą znajomością React i TypeScript do dołączenia do naszego zespołu. Praca w pełni zdalna z Polski.` },
  { name: 'Dutch-tech', expected: 'dutch',
    text: `We zoeken een ervaren frontend developer met kennis van React en TypeScript voor ons team in Amsterdam. Remote werken is mogelijk.` },
  { name: 'English-very-short', expected: 'english',
    text: `Senior Frontend Engineer. We are hiring.` },
  { name: 'English-Job-Title-Heavy', expected: 'english',
    text: `Senior Software Engineer | Frontend | React | TypeScript | Remote | $120k-$180k | Full-time | About the Role: Build customer-facing web applications using modern tooling.` },
  { name: 'Italian-About-the-job-prefix', expected: 'italian',
    text: `About the job Stiamo cercando uno sviluppatore frontend senior con esperienza in React e TypeScript per unirsi al nostro team distribuito.` },
  { name: 'Mixed-English-Italian (Italian dominates)', expected: 'italian',
    text: `We are hiring a senior frontend developer. Stiamo cercando uno sviluppatore frontend senior con esperienza in React. Position is based in Milan with remote-first culture.` },
  { name: 'Spanish-LATAM-style', expected: 'spanish',
    text: `Empresa multinacional busca desarrollador frontend con experiencia en React y TypeScript. Trabajo 100% remoto desde cualquier país de Latinoamérica.` },
  { name: 'French-Canadian', expected: 'french',
    text: `Nous cherchons un développeur frontend senior pour rejoindre notre équipe à Montréal. Expérience avec React et TypeScript requise.` },
  { name: 'German-tech', expected: 'german',
    text: `Wir suchen einen erfahrenen Frontend-Entwickler mit Kenntnissen in React und TypeScript für unser wachsendes Team. Sie arbeiten an modernen Webanwendungen.` },
];

const progress = makeProgress(cases.length * models.length);

async function detect(modelName: string, text: string): Promise<string> {
  const raw = await llmChat({ provider: resolveProvider('ollama'), model: modelName, numCtx, systemPrompt: ACTIVE_LANG_PROMPT, userContent: text });
  try {
    return String((JSON.parse(jsonrepair(raw)) as Record<string, unknown>).language ?? '')
      .toLowerCase()
      .trim();
  } catch {
    return '';
  }
}

evalite.each<string>(models.map((m) => ({ name: m, input: m })))('lang-detect', {
  data: async () => cases.map((c) => ({ input: { text: c.text, name: c.name }, expected: c.expected })),
  task: async (input, modelName): Promise<string> => {
    const got = await detect(modelName, input.text);
    progress(modelName, got || '—', input.name);
    return got;
  },
  scorers: [{ name: 'accuracy', scorer: ({ output, expected }) => (output === expected ? 1 : 0) }],
  columns: ({ input, output, expected }) => [
    { label: 'expected', value: expected },
    { label: 'got', value: output || '—' },
    { label: 'case', value: input.name },
  ],
});
