/** The description every synthetic pane carries. */
export const BODY = 'We build dashboards in React and TypeScript. '.repeat(4);

/** The live company link nests the name's own link, which no parser rebuilds, so the name is text. */
const keyedHeader = (id: string) => `<div>
      <a href="https://www.linkedin.com/company/acme/life/"><div><figure></figure><p>Acme</p></div></a>
      <p><a href="https://www.linkedin.com/jobs/view/${id}/?trackingId=x">Founding Engineer</a></p>
      <p><span>Warsaw, Mazowieckie, Poland</span> · <span><strong>4 hours ago</strong></span> · <span>2 people clicked apply</span></p>
      <div><a href="https://www.linkedin.com/jobs/search-results/?currentJobId=${id}"><span><span>Hybrid</span></span></a></div>
      <div><a href="https://www.linkedin.com/jobs/search-results/?currentJobId=${id}"><span><span>Full-time</span></span></a></div>
      <div><button aria-label="Save the job"><span>Save</span></button></div>
    </div>`;

/** LinkedIn's layout since 2026-10-06: blocks keyed by the posting id, no data-sdui-component. */
export const keyedPaneBody = (
  id: string,
  about = `id="JobDetails_AboutTheJob_${id}" componentkey="JobDetails_AboutTheJob_${id}"`,
) => `<div data-testid="lazy-column" componentkey="f1edfe32-61a5-4bed-985a-be4deb50b6ae">
    ${keyedHeader(id)}
    <div>
      <div id="JobMatchRef_${id}" componentkey="JobMatchRef_${id}"><p>Your profile and resume match some required qualifications</p></div>
      <div ${about}>
        <div><h2>About the job</h2></div>
        <div><p><span>${BODY}</span></p></div>
        <p><span><button><span>…</span><span> more</span></button></span></p>
      </div>
      <div id="JobDetails_AboutTheCompany_${id}" componentkey="JobDetails_AboutTheCompany_${id}">
        <h2>About the company</h2><a href="https://www.linkedin.com/company/acme/">Acme 12,345 followers</a>
      </div>
    </div>
  </div>`;

/** The keyed pane as a whole page, under the tab title LinkedIn gives the open posting. */
export const keyedPane = (id: string, about?: string) => `<!doctype html><html><head>
  <title>Founding Engineer | Acme | LinkedIn</title></head><body>
  ${keyedPaneBody(id, about)}</body></html>`;

/**
 * LinkedIn's layout as seen 2026-10-30: the description block has lost its key and its text sits in
 * an expandable text box, the same box the company's posts below it use.
 */
export const textBoxPane = (id: string) => `<!doctype html><html><head>
  <title>Founding Engineer | Acme | LinkedIn</title></head><body>
  <div data-testid="lazy-column" componentkey="48a9e7c8-9e33-44b0-bfc8-03741e678586">
    ${keyedHeader(id)}
    <div>
      <div id="JobMatchRef_${id}" componentkey="JobMatchRef_${id}"><p>Your profile and resume match some required qualifications</p></div>
      <div>
        <div></div>
        <div><h2>About the job</h2></div>
        <p><span tabindex="-1" data-testid="expandable-text-box">${BODY}</span></p>
      </div>
      <div id="JobDetails_AboutTheCompany_${id}" componentkey="JobDetails_AboutTheCompany_${id}">
        <h2>About the company</h2><a href="https://www.linkedin.com/company/acme/">Acme 12,345 followers</a>
        <p><span tabindex="-1" data-testid="expandable-text-box">Our new Vilnius office opened this week, and we are hiring there too.</span></p>
      </div>
    </div>
  </div></body></html>`;

/**
 * A posting's own page in the keyed layout: the title is text and the badges link to the posting,
 * and the description shares a parent with sections below it that link to the posting too.
 */
export const keyedJobPageBody = (
  id: string,
) => `<div data-testid="lazy-column" componentkey="0ff643c8-5e17-48e3-a3f6-21b1eed0854a">
    <div></div>
    <div>
      <a href="https://www.linkedin.com/company/acme/life/"><div><figure></figure><p>Acme</p></div></a>
      <p>Founding Engineer</p>
      <p><span>Lithuania</span> · <span><strong>11 hours ago</strong></span> · <span>49 people clicked apply</span></p>
      <div><a href="https://www.linkedin.com/jobs/view/${id}/"><span><span>Hybrid</span></span></a></div>
      <div><a href="https://www.linkedin.com/jobs/view/${id}/"><span><span>Full-time</span></span></a></div>
      <div><button aria-label="Easy Apply to this job"><span>Easy Apply</span></button></div>
      <div><button aria-label="Save the job"><span>Save</span></button></div>
    </div>
    <div>
      <div><p>Use AI to assess how you fit</p></div>
      <div id="JobDetails_AboutTheJob_${id}" componentkey="JobDetails_AboutTheJob_${id}">
        <div><h2>About the job</h2></div>
        <div><p><span>${BODY}</span></p></div>
        <p><span><button><span>…</span><span> more</span></button></span></p>
      </div>
      <div id="JobDetails_AboutTheCompany_${id}" componentkey="JobDetails_AboutTheCompany_${id}">
        <a href="https://www.linkedin.com/company/acme/">Acme 12,345 followers</a>
        <a href="https://www.linkedin.com/jobs/view/${id}/">I’m interested</a>
      </div>
      <div id="JobDetailsSimilarJobsSlot_${id}" componentkey="JobDetailsSimilarJobsSlot_${id}">
        <a href="https://www.linkedin.com/jobs/view/4000000077/"><div><p>Full Stack Developer</p>
          <p><span>Globex</span>·<span>Vilnius</span></p><span>Remote</span><p>Over 100 applicants</p></div></a>
      </div>
    </div>
  </div>`;
