import { describe, it, expect } from 'vitest';
import { scoreRelevance } from '#src/relevance-score.js';

// Every case here is a real posting the bench fixture also covers
// (scripts/llm-bench/fixtures/relevance-cases.json). The bench measures whether
// the model extracts these fields correctly; these tests pin what the scoring
// does with them once extracted, without needing a model.

describe('scoreRelevance', () => {
  describe('area gate', () => {
    it('keeps a frontend role', () => {
      expect(scoreRelevance({ area: 'frontend', mainFrontendFw: 'React' }, '').isRelevant).toBe(
        true,
      );
    });

    it('drops backend, mobile, devops, qa and aitraining roles', () => {
      for (const area of ['backend', 'mobile', 'devops', 'qa', 'aitraining', 'cms', 'data']) {
        expect(scoreRelevance({ area }, '').isRelevant).toBe(false);
      }
    });

    it('drops an unknown/blank area rather than guessing', () => {
      expect(scoreRelevance({ area: '' }, '').isRelevant).toBe(false);
    });
  });

  describe('fullstack, scored by its primary server language', () => {
    it('keeps a Node/TypeScript fullstack role (smava)', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'Node.js', mainFrontendFw: 'React' },
        'TypeScript/Node.js services and a TypeScript React-based UI',
      );
      expect(r).toEqual({ isRelevant: true, reason: 'fullstack[js] 3' });
    });

    it('drops a Kotlin-core fullstack role (SD Solutions)', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'Kotlin', mainFrontendFw: 'React' },
        'Strong Kotlin/JVM backend skills; solid React/TypeScript frontend skills',
      );
      expect(r).toEqual({ isRelevant: false, reason: 'fullstack[other] 1' });
    });

    it('drops a Python-core fullstack role (Valon)', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'Python', mainFrontendFw: 'React' },
        'Scale backend services using Python, Docker, and Kubernetes',
      );
      expect(r.isRelevant).toBe(false);
    });

    it('drops a Node role that advertises a backend tilt (Whering)', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'TypeScript', mainFrontendFw: 'React' },
        "You're backend-heavy and full-stack capable. Your home base is backend (TypeScript/NestJS)",
      );
      expect(r).toEqual({ isRelevant: false, reason: 'fullstack[js] 1' });
    });

    it('matches the tilt phrase in its other spellings', () => {
      for (const phrase of [
        'Senior Golang Developer (Fullstack, BE-Heavy)',
        'a backend-leaning product engineer',
        'you will be primarily server-side',
        'occasional frontend components',
      ]) {
        const r = scoreRelevance(
          { area: 'fullstack', mainBackendLang: 'Node.js', mainFrontendFw: 'React' },
          phrase,
        );
        expect(r.isRelevant, phrase).toBe(false);
      }
    });

    it('keeps a fullstack role with no named server language', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'none', mainFrontendFw: 'Vue' },
        'build product features end to end',
      );
      expect(r).toEqual({ isRelevant: true, reason: 'fullstack[none] 3' });
    });
  });

  describe('overrides that ignore the area label', () => {
    it('drops a cloud-infrastructure role titled Full Stack (AWS posting)', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'none', mainFrontendFw: 'React', cloudHeavy: true },
        'provision CloudFront, EC2, Lambda, S3, CloudFormation',
      );
      expect(r).toEqual({ isRelevant: false, reason: 'devops[cloud]' });
    });

    it('drops a fullstack role whose week is infra with the UI a footnote (Recrutopia)', () => {
      const r = scoreRelevance(
        {
          area: 'fullstack',
          mainBackendLang: 'Node.js',
          mainFrontendFw: 'React',
          cloudHeavy: false,
          workSplit: { frontend: 30, backend: 30, fullstack: 20, devops: 20 },
        },
        'Software Developer — Full-Stack & DevOps. Build user interfaces using React. Azure DevOps, pipelines, container services.',
      );
      expect(r).toEqual({ isRelevant: false, reason: 'devops[share 20/ui 30]' });
    });

    it('keeps a fullstack role with the same devops share but a real UI half (smava)', () => {
      const r = scoreRelevance(
        {
          area: 'fullstack',
          mainBackendLang: 'Node.js',
          mainFrontendFw: 'React',
          cloudHeavy: false,
          workSplit: { frontend: 40, backend: 40, fullstack: 0, devops: 20 },
        },
        'TypeScript/Node.js services and a TypeScript React-based UI on AWS, including DevOps responsibilities',
      );
      expect(r).toEqual({ isRelevant: true, reason: 'fullstack[js] 3' });
    });

    it('leaves the gate untouched on the local route, which emits no workSplit', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'Node.js', mainFrontendFw: 'React' },
        'build features end to end with Node and React',
      );
      expect(r).toEqual({ isRelevant: true, reason: 'fullstack[js] 3' });
    });

    it('drops an Angular role the model labelled frontend (CAI posting)', () => {
      const r = scoreRelevance(
        { area: 'frontend', mainBackendLang: 'none', mainFrontendFw: 'Angular' },
        'develop and unit test frontend solutions using Angular (v17+)',
      );
      expect(r).toEqual({ isRelevant: false, reason: 'angular[stack]' });
    });

    it('does not treat "JavaScript" as the Java backend', () => {
      const r = scoreRelevance(
        { area: 'fullstack', mainBackendLang: 'JavaScript', mainFrontendFw: 'React' },
        'build features in JavaScript across the stack',
      );
      expect(r.isRelevant).toBe(true);
    });
  });
});
