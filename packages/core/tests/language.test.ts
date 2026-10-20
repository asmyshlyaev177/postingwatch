import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('#src/config.js', () => ({
  config: { allowedLanguages: ['english'], languageMinChars: 200 },
}));
vi.mock('#src/debug.js', () => ({ log: vi.fn() }));

import { config } from '#src/config.js';
import { isAllowedLanguage } from '#src/language.js';

type MutableConfig = { allowedLanguages: string[]; languageMinChars: number };
const mc = config as unknown as MutableConfig;

const LONG_ENGLISH =
  'We are looking for an experienced software engineer to join our growing team. ' +
  'Your responsibilities include building modern web applications and collaborating ' +
  'with other engineers and designers. Proficiency in TypeScript and React is ' +
  'required. We offer flexible hours and the option to work remotely. Strong ' +
  'communication skills and a collaborative mindset are expected. ';

const LONG_GERMAN =
  'Wir suchen einen erfahrenen Senior Engineer für unser wachsendes Team. ' +
  'Kenntnisse in React, TypeScript und Node.js sind erforderlich. ' +
  'Erfahrung mit Docker, Kubernetes und AWS wird vorausgesetzt. ' +
  'Sie arbeiten mit REST APIs, GraphQL und modernen CI/CD Pipelines. ' +
  'Sehr gute Kommunikationsfähigkeiten auf Deutsch werden vorausgesetzt. ';

beforeEach(() => {
  mc.allowedLanguages = ['english'];
  mc.languageMinChars = 200;
});

const url = '';

describe('isAllowedLanguage', () => {
  it('allows everything when allowedLanguages is empty', async () => {
    mc.allowedLanguages = [];
    expect(await isAllowedLanguage(LONG_GERMAN.repeat(4), url)).toEqual({ ok: true });
  });

  it('fails open on samples too short for any detector to judge', async () => {
    expect(await isAllowedLanguage('Hallo Welt', url)).toEqual({ ok: true });
  });

  it('passes chrome-only LinkedIn text (~1000 chars) via cld3', async () => {
    mc.languageMinChars = 2000; // stays under boundary → cld3 path
    const chromeOnly =
      'BairesDevJavascript Developer - Remote Work Sofia City, Bulgaria · 6 days ago · 12 people clicked applyPromoted by hirer · Responses managed off LinkedInRemoteFull-timeApplySave'.repeat(
        6,
      );
    expect(chromeOnly.length).toBeLessThan(2000);
    expect((await isAllowedLanguage(chromeOnly, url)).ok).toBe(true);
  });

  it('passes when the detector finds an allowed language', async () => {
    mc.allowedLanguages = ['english', 'russian'];
    expect((await isAllowedLanguage(LONG_ENGLISH, url)).ok).toBe(true);
  });

  it('drops when the detector finds a non-allowed language', async () => {
    mc.allowedLanguages = ['english', 'russian'];
    expect((await isAllowedLanguage(LONG_GERMAN, url)).ok).toBe(false);
  });

  it('drops a short-but-complete Chinese posting via cld3', async () => {
    mc.allowedLanguages = ['english', 'russian'];
    mc.languageMinChars = 1000;
    // Real LinkedIn Chinese posting from debug-20260704: only ~300 chars, below
    // the boundary, so it routes to cld3 which reads CJK reliably at this length.
    const CHINESE =
      '职位来源于智联招聘。岗位职责：1、协同UI设计师完成前端页面设计；2、与后台工程师配合，共同完成功能的开发和测试；' +
      '3、研究Web前端技术的发展，丰富页面交互方式；4、负责数据可视化的前端开发；5、维护及优化前端页面性能，优化交互体验；' +
      '6、解决主流浏览器的兼容性问题。任职要求：1、三年以上前端开发经验，计算机、软件类相关专业专科以上学历；' +
      '2、熟练掌握React框架、JavaScript、Ajax等前端开发技术；3、理解Web标准、浏览器端原理以及性能优化等方面的知识；' +
      '4、熟悉不同浏览器下的兼容性调整；5、有良好的代码风格和编程素养，较强的逻辑分析和解决问题能力。以担保或任何理由索要财物，扣押证照，均涉嫌违法。';
    expect(CHINESE.length).toBeLessThan(mc.languageMinChars);
    expect((await isAllowedLanguage(CHINESE, url)).ok).toBe(false);
  });

  it('drops a Polish posting under an English site template', async () => {
    // nofluffjobs renders category, voivodeships and "Must have" in English; that
    // header is the first 972 chars, about a fifth of the posting. The rest is Polish.
    const posting = readFileSync(
      new URL('./fixtures/nofluffjobs-polish-english-header.md', import.meta.url),
      'utf8',
    );
    expect(posting.length).toBeGreaterThan(mc.languageMinChars); // franc path
    expect(await isAllowedLanguage(posting, url)).toEqual({ ok: false, code: 'pl' });
  });

  it('keeps a bilingual posting whose English part is the minority', async () => {
    const bilingual = LONG_ENGLISH.repeat(6) + LONG_GERMAN.repeat(8);
    expect(await isAllowedLanguage(bilingual, url)).toEqual({ ok: true, code: 'de' });
  });

  it('keeps an English posting with a short Polish consent footer', async () => {
    const footer =
      'Wyrażam zgodę na przetwarzanie moich danych osobowych dla potrzeb niezbędnych do realizacji procesu rekrutacji zgodnie z RODO. ';
    expect((await isAllowedLanguage(LONG_ENGLISH.repeat(6) + footer.repeat(2), url)).ok).toBe(true);
  });

  it('allowed-list check is case-insensitive', async () => {
    // The settings may carry "English,Russian"; detectors return lowercase. Must match.
    mc.allowedLanguages = ['English', 'Russian'];
    expect((await isAllowedLanguage(LONG_ENGLISH, url)).ok).toBe(true);
  });
});

// Short (~60–160 char) one-to-two-sentence job snippets across the most common
// posting languages — the band that routes to cld3. `name` is cld3's detected
// language mapped through iso-639-3 (note "panjabi", the ISO spelling). null =
// cld3 can't reliably distinguish it, so it fails open. Verified empirically.
const SHORT_SAMPLES: [language: string, name: string | null, text: string][] = [
  [
    'English',
    'english',
    'We are looking for an experienced software engineer to join our growing remote team. Strong TypeScript and React skills are required.',
  ],
  [
    'Chinese',
    'chinese',
    '我们正在寻找一位经验丰富的前端开发工程师加入我们不断发展的团队，需要熟练掌握 React 和 TypeScript。',
  ],
  [
    'Spanish',
    'spanish',
    'Buscamos un desarrollador de software con experiencia para unirse a nuestro equipo remoto. Se requiere dominio de TypeScript y React.',
  ],
  [
    'Hindi',
    'hindi',
    'हम अपनी बढ़ती हुई टीम में शामिल होने के लिए एक अनुभवी सॉफ्टवेयर इंजीनियर की तलाश कर रहे हैं। रिएक्ट और टाइपस्क्रिप्ट का ज्ञान आवश्यक है।',
  ],
  [
    'Portuguese',
    'portuguese',
    'Estamos à procura de um engenheiro de software experiente para se juntar à nossa equipa remota. É necessário domínio de TypeScript e React.',
  ],
  [
    'Bengali',
    'bengali',
    'আমরা আমাদের ক্রমবর্ধমান দলে যোগ দেওয়ার জন্য একজন অভিজ্ঞ সফটওয়্যার প্রকৌশলী খুঁজছি। রিঅ্যাক্ট এবং টাইপস্ক্রিপ্টের জ্ঞান প্রয়োজন।',
  ],
  [
    'Russian',
    'russian',
    'Мы ищем опытного инженера-программиста в нашу растущую удалённую команду. Требуется уверенное знание TypeScript и React.',
  ],
  [
    'Japanese',
    'japanese',
    '成長中のリモートチームに参加していただける経験豊富なソフトウェアエンジニアを募集しています。ReactとTypeScriptのスキルが必要です。',
  ],
  [
    'Punjabi',
    'panjabi',
    'ਅਸੀਂ ਆਪਣੀ ਵਧ ਰਹੀ ਟੀਮ ਵਿੱਚ ਸ਼ਾਮਲ ਹੋਣ ਲਈ ਇੱਕ ਤਜਰਬੇਕਾਰ ਸਾਫਟਵੇਅਰ ਇੰਜੀਨੀਅਰ ਦੀ ਭਾਲ ਕਰ ਰਹੇ ਹਾਂ। ਰੀਐਕਟ ਅਤੇ ਟਾਈਪਸਕ੍ਰਿਪਟ ਦਾ ਗਿਆਨ ਜ਼ਰੂਰੀ ਹੈ।',
  ],
  [
    'Turkish',
    'turkish',
    'Büyüyen uzaktan ekibimize katılacak deneyimli bir yazılım mühendisi arıyoruz. TypeScript ve React bilgisi gereklidir.',
  ],
  [
    'Vietnamese',
    'vietnamese',
    'Chúng tôi đang tìm kiếm một kỹ sư phần mềm giàu kinh nghiệm để tham gia nhóm làm việc từ xa của chúng tôi. Yêu cầu thành thạo TypeScript và React.',
  ],
  [
    'Arabic',
    'arabic',
    'نبحث عن مهندس برمجيات ذي خبرة للانضمام إلى فريقنا المتنامي عن بُعد. يُشترط إتقان TypeScript و React.',
  ],
  [
    'Telugu',
    'telugu',
    'మా విస్తరిస్తున్న రిమోట్ బృందంలో చేరడానికి అనుభవం ఉన్న సాఫ్ట్‌వేర్ ఇంజనీర్ కోసం మేము వెతుకుతున్నాము. రియాక్ట్ మరియు టైప్‌స్క్రిప్ట్ పరిజ్ఞానం అవసరం.',
  ],
  [
    'Korean',
    'korean',
    '성장하는 원격 팀에 합류할 경험이 풍부한 소프트웨어 엔지니어를 찾고 있습니다. React와 TypeScript 능력이 필요합니다.',
  ],
  [
    'Tamil',
    'tamil',
    'எங்கள் வளர்ந்து வரும் தொலைநிலை குழுவில் இணைய அனுபவம் வாய்ந்த மென்பொருள் பொறியாளரைத் தேடுகிறோம். ரியாக்ட் மற்றும் டைப்ஸ்கிரிப்ட் அறிவு அவசியம்.',
  ],
  [
    'Urdu',
    'urdu',
    'ہم اپنی بڑھتی ہوئی ریموٹ ٹیم میں شامل ہونے کے لیے ایک تجربہ کار سافٹ ویئر انجینئر کی تلاش میں ہیں۔ ری ایکٹ اور ٹائپ اسکرپٹ کا علم ضروری ہے۔',
  ],
  [
    'German',
    'german',
    'Wir suchen einen erfahrenen Softwareentwickler für unser wachsendes Remote-Team. Fundierte Kenntnisse in TypeScript und React sind erforderlich.',
  ],
  [
    'French',
    'french',
    'Nous recherchons un ingénieur logiciel expérimenté pour rejoindre notre équipe à distance en pleine croissance. Une maîtrise de TypeScript et React est requise.',
  ],
  // cld3 conflates Indonesian with the Malay macrolanguage and marks it
  // unreliable, so it fails open (kept) rather than being confidently dropped.
  [
    'Indonesian',
    null,
    'Kami mencari seorang insinyur perangkat lunak berpengalaman untuk bergabung dengan tim jarak jauh kami yang berkembang. Diperlukan penguasaan TypeScript dan React.',
  ],
];

describe('isAllowedLanguage — short multilingual postings (cld3 path)', () => {
  beforeEach(() => {
    mc.languageMinChars = 1000; // samples are <200 chars → always the cld3 band
  });

  it.each(SHORT_SAMPLES)('handles a short %s posting', async (label, name, text) => {
    expect(text.length).toBeLessThan(mc.languageMinChars); // routes to cld3, not franc

    // Under an English-only allow-list, non-English postings are dropped —
    // except ones cld3 can't reliably classify (name === null), which fail open.
    mc.allowedLanguages = ['english'];
    const englishOnly = await isAllowedLanguage(text, url);
    expect(englishOnly.ok).toBe(label === 'English' || name === null);

    // When its own detected language is allowed, the posting passes.
    if (name) {
      mc.allowedLanguages = [name];
      expect((await isAllowedLanguage(text, url)).ok).toBe(true);
    }
  });
});
