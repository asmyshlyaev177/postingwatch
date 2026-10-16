/** The boards a fresh install walks: seeded into settings.jsonc as JOB_SITES, and the file
 *  decides from then on. Kept as the dashboard shows them, notes and switched-off sites too. */
export const DEFAULT_JOB_SITES = `// Employer ATS boards read straight from vendor JSON — no browser, no search
// engine. Boards are discovered from the ATS job URLs every other site yields
// (data/ats-boards.json), and each run polls the least-recently-read slice.
// Not a real URL: src/handlers/ats.ts answers without navigating.
https://ats.local/boards

// Google ATS search (briansjobsearch.com approach). The googleHandler ignores
// this placeholder query and drives the sweep at run time: one Google search per
// board (site:lever.co "Frontend" after:<today−MAX_AGE_DAYS>, …), then scrapes
// the organic result links (Lever, Ashby, SmartRecruiters, …) as detail pages.
// The sweep runs on a SEPARATE throwaway-profile browser (data/google-profile,
// port 9224) so it never touches the user's logged-in Google account; detail
// pages are fetched on the main browser. Fetches one page at a time.
// derived from this board https://briansjobsearch.com/?job=Frontend&time=24hours&campaign=Frontend
https://www.google.com/search?q=postingwatch-ats-frontend

https://my.greenhouse.io/jobs?query=react&date_posted=past_five_days&work_type[]=remote
https://wellfound.com/jobs
https://www.workingnomads.com/jobs?tag=react&sort=date
https://remoteok.com/remote-react-jobs
https://www.realworkfromanywhere.com/remote-frontend-jobs
https://javascript.jobs/remote
// https://relocate.me/international-jobs?query=React&country=&region%5B%5D=Europe&country%5B%5D=Netherlands&city%5B%5D=Amsterdam&city%5B%5D=The+Hague&city%5B%5D=Best&country%5B%5D=Germany&city%5B%5D=Hamburg&city%5B%5D=Berlin&country%5B%5D=United+Kingdom&city%5B%5D=London&country%5B%5D=Bulgaria&city%5B%5D=Sofia&country%5B%5D=Cyprus&city%5B%5D=Limassol&country%5B%5D=Portugal&city%5B%5D=Lisbon&country%5B%5D=Spain&city%5B%5D=Barcelona&city%5B%5D=San+Sebastian&type%5B%5D=remote
https://jobs.workable.com/search?query=React&workplace=remote&day_range=7
// https://4dayweek.io/react-jobs
https://www.ycombinator.com/jobs
https://startup.jobs/react-jobs?remote=true&since=7d
https://reactjobs.io/?isRemote=true
https://news.ycombinator.com/jobs
https://arc.dev/dashboard/d/global-remote-jobs/browse
https://builtin.com/jobs/remote/engineering/software-engineering?search=Frontend&daysSinceUpdated=7&skills=React&allLocations=true
https://remotefirstjobs.com/jobs/frontend?category=software_development&order_by=most_recent&posted_within=7d&remote=1
https://www.remotefrontendjobs.com/
// Not the front-end category: WWR still links it but has not populated it
// since at least 2026-08-24 (0 jobs in the HTML and its RSS). Front-end roles
// land here instead.
https://weworkremotely.com/categories/remote-full-stack-programming-jobs
https://findwork.dev/?search=category%3Afrontend&date_range__gte=7&sort_by=date&page=1
https://whoishiring.io/search/-1.2999/-32.6511/2.0000?order=time&search=frontend&time=now-7d

// Indeed, roles open to contractors outside the US.
//
// There is no "1099 contractor" search: a 1099-NEC is issued only to a US
// person, so the roles it finds are closed to everyone abroad. These searches
// find postings that name the paperwork used to pay a *foreign* contractor, or
// that say they hire outside the US. Few postings spell out the tax form, so
// they find less.
https://www.indeed.com/jobs?q=%22W-8BEN%22&l=Remote&fromage=7&sort=date
https://www.indeed.com/jobs?q=%22international+contractor%22+developer&l=Remote&fromage=7&sort=date
https://www.indeed.com/jobs?q=%22hire+anywhere%22+OR+%22work+from+anywhere%22+react&l=Remote&fromage=7&sort=date
// Employer-of-record / merchant-of-record names in a posting are a strong
// signal the company already pays contractors abroad and has the rails set up.
https://www.indeed.com/jobs?q=%28Deel+OR+%22Employer+of+Record%22+OR+Remote.com%29+react&l=Remote&fromage=7&sort=date

https://www.linkedin.com/jobs/search?keywords=React&location=Remote&geoId=92000001&f_TPR=r86400&f_WT=2&position=1&pageNum=0

// Welcome to the Jungle — status-only: notifies when the
// "All your matches" count changes (no per-job parsing).
https://app.welcometothejungle.com/

// https://www.dice.com/jobs?filters.employmentType=FULLTIME%7CPARTTIME%7CCONTRACTS&filters.postedDate=THREE&filters.workplaceTypes=Remote&q=reactjs

// EU Remote Jobs — filters are applied via the handler (the first search keyword, language="English").
https://euremotejobs.com/

https://jobs.techtree.dev/?q=react&salaryMin=0&salaryOnly=false&workMode=%5B%22remote%22%5D&location=%5B%5D&experience=%5B%5D&contract=%5B%5D&tech=%5B%5D&stage=%5B%5D&equity=false&sort=newest

https://www.levels.fyi/jobs?locationSlug=georgia&postedAfterTimeType=days&postedAfterValue=2&searchText=Frontend&sortBy=date_published&workArrangements=remote

https://jaabz.com/jobs/programming/remote?keyword=frontend&experience_level=Mid-Senior+level&posted=3&search_submitted=1

// YC Work at a Startup — logged-in SPA; filters URL-encoded (remote only,
// eng FE/FS, no US visa required). Handler scrolls to load all jobs.
https://www.workatastartup.com/companies?demographic=any&hasEquity=any&hasSalary=any&industry=any&interviewProcess=any&jobType=any&layout=list-compact&remote=only&role=eng&role_type=fe&role_type=fs&sortBy=created_desc&tab=any&usVisaNotRequired=true

// Forcepull — server-rendered board. Detail pages carry a JSON-LD JobPosting.
// Handler drops region-restricted remote roles ("US only", "Canada only")
// unless allowed; Worldwide / Americas / European-timezone roles pass.
https://forcepull.com/jobs

// DEVjobs.at — Austrian board behind Vercel's bot checkpoint, so both list and
// detail pages go through the browser. Postings are mostly German even with
// englishOnly=on (that filter is about the workplace language, not the ad).
https://devjobs.at/jobs/search?text=react&workingModels=full-remote&englishOnly=on&sort=relevance

// ZipRecruiter Ireland — behind Cloudflare, so list and detail pages go through the
// browser. Newest first: without sort=published_at it lists by Best Match, and a run
// reads only the first page of 20.
https://www.ziprecruiter.ie/jobs/search?q=Frontend&l=New+Ross%2C+County+Wexford%2C+Ireland&lat=52.4&long=-6.94&d=&sort=published_at

// The four below all server-render the full posting + a JSON-LD JobPosting,
// so their handlers fetch detail pages over plain HTTPS (an http detail source).
https://www.arbeitnow.com/jobs/locations/remote?search=react&tags=&sort_by=newest&page=1
https://landing.jobs/jobs?page=1&gr=true&match=all&hd=false&t_co=false&t_st=false
https://nofluffjobs.com/remote/frontend?criteria=more%3Dno-travel%20%20jobLanguage%3Den&sort=newest
// NoDesk — the bare /remote-jobs/ board is every category (sales, support,
// hospitality…); /remote-jobs/react/ narrows it to React roles if the
// relevance gate ends up burning too many calls here.

// // WORKDAY
// https://capitalone.wd12.myworkdayjobs.com/Capital_One
// https://workday.wd5.myworkdayjobs.com/Workday
// https://hpe.wd5.myworkdayjobs.com/Jobsathpe
// https://mufgub.wd3.myworkdayjobs.com/MUFG-Careers
// https://generalmotors.wd5.myworkdayjobs.com/Careers_GM
// https://vanguard.wd5.myworkdayjobs.com/vanguard_external
// https://nike.wd1.myworkdayjobs.com/nke
// https://ag.wd3.myworkdayjobs.com/Airbus
// https://cat.wd5.myworkdayjobs.com/CaterpillarCareers
// https://kbr.wd5.myworkdayjobs.com/KBR_Careers
// https://gevernova.wd5.myworkdayjobs.com/Vernova_ExternalSite
// https://cox.wd1.myworkdayjobs.com/Cox_External_Career_Site_1
// https://gehc.wd5.myworkdayjobs.com/GEHC_ExternalSite
// https://stord.wd503.myworkdayjobs.com/Stord_External_Career
// https://slihrms.wd3.myworkdayjobs.com/Careers
// https://harriscomputer.wd3.myworkdayjobs.com/1
// https://thinkbrg.wd5.myworkdayjobs.com/brg_external_career_site
// https://ameriprise.wd5.myworkdayjobs.com/Ameriprise
// https://elanco.wd5.myworkdayjobs.com/External_Career
// https://bpinternational.wd3.myworkdayjobs.com/bpCareers
// https://tbc.wd12.myworkdayjobs.com/LyricCareers
// https://toyota.wd503.myworkdayjobs.com/TMNA
// https://alcon.wd5.myworkdayjobs.com/careers_alcon
// https://pfizer.wd1.myworkdayjobs.com/PfizerCareers
// https://lonza.wd3.myworkdayjobs.com/Lonza_Careers

https://nodesk.co/remote-jobs/`;
