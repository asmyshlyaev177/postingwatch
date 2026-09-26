export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  datePosted: string;
  description: string;
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

export const JOBS: Job[] = [
  {
    id: '10001',
    title: 'Senior Frontend Engineer',
    company: 'Acme Corp',
    location: 'Remote, United States',
    datePosted: daysAgo(0),
    description: `
About the Role

Acme Corp is looking for a Senior Frontend Engineer to join our fully remote product team. You will lead frontend architecture decisions, mentor junior engineers, and build the customer-facing dashboards used by thousands of businesses every day.

We work in a small, autonomous team with high ownership. You will work closely with product, design, and backend engineers to ship features end-to-end.

What You'll Do

- Architect and implement scalable React and TypeScript applications
- Own the frontend performance budget and Core Web Vitals across all product surfaces
- Define and enforce coding standards, component APIs, and testing practices
- Collaborate with designers to translate Figma mocks into polished, accessible UI
- Participate in code reviews, technical planning, and incident response

Requirements

- 5+ years of professional frontend engineering experience
- Deep expertise in React, TypeScript, and modern CSS
- Experience with Next.js or similar SSR/SSG frameworks
- Strong understanding of browser internals, rendering, and performance profiling
- Ability to work independently in an async-first remote environment
- Excellent written communication skills

Nice to Have

- Experience with Tailwind CSS, Radix UI, or similar design-system tooling
- Familiarity with GraphQL and REST API design
- Prior experience at a SaaS or developer-tools company

Benefits

- Fully remote — work from anywhere in the US
- Competitive salary ($160k–$200k depending on experience)
- Equity package
- Health, dental, and vision insurance
- $2,000 home-office setup stipend
- Unlimited PTO with a minimum two-week policy
    `.trim(),
  },
  {
    id: '10002',
    title: 'Backend Engineer',
    company: 'TechCorp',
    location: 'Remote, Canada',
    datePosted: daysAgo(1),
    description: `
About TechCorp

TechCorp builds data infrastructure for the modern enterprise. Our platform processes billions of events per day across thousands of customers. We are a remote-first company with employees across North America and Europe.

The Role

We are hiring a Backend Engineer to join the Data Platform team. You will design and maintain the high-throughput pipelines that move, transform, and index data at scale. This is a backend-heavy role with significant exposure to distributed systems and infrastructure.

Responsibilities

- Design, build, and operate data pipelines processing millions of events per second using Python and Go
- Improve reliability, latency, and cost efficiency of our Kafka and Flink streaming infrastructure
- Collaborate with SRE to define SLOs, runbooks, and on-call playbooks
- Write comprehensive tests and documentation for all services you own
- Participate in architecture reviews and drive technical direction for the team

What We're Looking For

- 3+ years of backend engineering experience, preferably in Python or Go
- Solid understanding of distributed systems concepts (consensus, partitioning, backpressure)
- Experience with message queues (Kafka, RabbitMQ, or similar)
- Comfort operating services in production: metrics, alerting, incident response
- Self-directed with strong problem-solving skills

Bonus Points

- Experience with Apache Flink, Spark, or similar stream-processing frameworks
- Knowledge of Kubernetes, Helm, and Terraform
- Open-source contributions

Compensation

- Salary: CAD $130k–$165k
- Remote-first with flexible hours
- Comprehensive benefits and RRSP matching
    `.trim(),
  },
  {
    id: '10003',
    title: 'Fullstack Developer',
    company: 'StartupXYZ',
    location: 'Remote, Europe',
    datePosted: daysAgo(2),
    description: `
About StartupXYZ

StartupXYZ is an early-stage startup building the next generation of project management tooling for software teams. We are a small, fully remote team of 12 engineers and are growing fast. If you want to have a real impact on the product and company direction, this is the role for you.

Role Overview

We are looking for a Fullstack Developer who is comfortable working across the entire stack — from React components to Node.js APIs to PostgreSQL schemas. You will be one of the founding engineers, helping us ship the core product and establish our engineering culture.

Day-to-Day Responsibilities

- Build and maintain React frontend features with TypeScript and Tailwind CSS
- Develop RESTful APIs in Node.js (Express) and GraphQL resolvers
- Design and migrate PostgreSQL schemas; write efficient, well-indexed queries
- Write unit and integration tests using Vitest and Playwright
- Contribute to infrastructure and CI/CD pipelines on AWS

Skills and Experience

- 2+ years of professional fullstack development experience
- Proficiency in React (hooks, context, suspense) and TypeScript
- Strong Node.js and SQL skills
- Familiarity with REST and GraphQL API design
- Experience shipping production web applications

What We Offer

- Fully remote — anywhere in Europe or UTC±3
- Salary: €70k–€95k depending on experience and location
- Meaningful early-stage equity
- 30 days paid vacation
- Learning budget of €1,500/year
- Async-first culture with no mandatory meetings before 10:00 CET
    `.trim(),
  },
];

export function getJob(id: string): Job | undefined {
  return JOBS.find((j) => j.id === id);
}
