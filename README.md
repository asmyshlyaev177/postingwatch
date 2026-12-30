# PostingWatch

PostingWatch is a free, open source AI job search tool that runs on your own computer. It checks LinkedIn, Indeed, company career pages and dozens of other job boards, reads every new posting, and sends you job alerts only for the ones that fit, by email or Telegram.

It doesn't apply for you, and it never asks for your resume.

![The PostingWatch dashboard: a list of job postings, each marked as sent or with the reason it was dropped](docs/images/dashboard.png)

*A search for remote designer jobs, with made-up companies. "Sent" jobs passed every filter. "Hires only in United States" marks a remote job that is closed to people elsewhere, and "ghost?" one that may not be a real opening.*

## Why not just use LinkedIn job alerts?

Job alerts match a few words in a posting. PostingWatch reads the whole text, so it can tell you what an alert can't:

- **Is the remote job open to you?** Many hire in one country only. Those are set aside, with the country named.
- **Is it a ghost job?** Old listings, agency listings and jobs posted again and again often have no real opening behind them. They get a "ghost?" warning, or you can have them dropped.
- **Does the work match what you do?** The AI looks at the duties, whatever the job title says.
- **Have you seen it already?** The same job on five job boards reaches you once.

You also set plain rules: words to require or avoid, remote, hybrid or on-site, places and companies to block. The AI also checks the salary and the languages a job asks for. When it is unsure, it keeps the job. Every dropped job stays in the list with its reason, so you can check them.

## What you need

- **A computer** with about 10 GB of free disk space. The installer is tested on Windows 11, macOS 15, Ubuntu, Linux Mint, Fedora and Arch. It also supports Windows 10, and Macs with Apple silicon or Intel.
- **An [OpenRouter](https://openrouter.ai) account** for the AI. It charges for what you use, about $5 a month for a daily search. New accounts get a small free allowance to test with, and [you can also run PostingWatch without AI](#cost).
- **For alerts, Telegram or an email account** such as Gmail. Optional, because PostingWatch also has its own page with the jobs.

It works for any profession. The default settings are for a frontend developer, and the setup replaces them with yours.

## Install

You paste one line, which runs an install script. You can read the script first: [install.ps1](install.ps1) for Windows, [install.sh](install.sh) for macOS and Linux. It installs:

| What | Why |
| --- | --- |
| PostingWatch | the app, with the tools it runs on (Node.js, pnpm and uv), all in your user folder |
| [Podman](https://podman.io) | runs PostingWatch's browser in a container, apart from your own browser and its logins |
| A browser image | the browser that opens the job boards: about 2 GB to download, 8 GB on disk |

It asks for your password only to install Podman and what Podman needs. A computer that can't run Podman gets the Brave browser instead ([details](docs/install.md)). The download can take 10 minutes or more.

**Windows:** open PowerShell from the Start menu, paste this line and press Enter.

```powershell
irm https://raw.githubusercontent.com/asmyshlyaev177/postingwatch/main/install.ps1 | iex
```

Podman needs WSL, a free Windows feature. If your PC doesn't have it, Windows asks for permission to add it. Then restart your PC, and the install continues after you sign in.

**macOS and Linux:** open Terminal, paste this line and press Enter.

```bash
curl -fsSL https://raw.githubusercontent.com/asmyshlyaev177/postingwatch/main/install.sh | bash
```

PostingWatch then opens in your browser. Next time, start it from the desktop shortcut, or from the app menu on Linux.

You can also [install it by hand with git](docs/install.md#by-hand), [update it](docs/install.md#updating) or [remove it](docs/install.md#removing-it).

## First setup

1. **Connect the AI.** Create a key at [openrouter.ai/keys](https://openrouter.ai/keys). It works like a password for your OpenRouter account. Paste it in and press Test connection.
2. **Describe the job you want** in your own words, for example: *"Remote product designer, mid-level or senior. I live in Brazil and speak English and Portuguese. At least $3,000 a month. No internships."* PostingWatch writes the filters and picks job boards for you. Check them and save.
3. **Press Run.** Most runs take 7 to 15 minutes. The jobs that fit are under Sent.
4. **Turn on alerts** under Settings → Notifications: [Telegram](docs/settings.md#telegram-alerts) or [email](docs/settings.md#email-alerts).

To search again by itself, for example every 3 hours, set the time next to Run and press the play button. This works while your computer is awake and the PostingWatch window stays open. You can also [run it as a background service](docs/running.md#commands).

## Which job boards does it search?

PostingWatch starts with LinkedIn, Indeed, Google and company career pages (Greenhouse, Lever, Ashby, Workday and others), so you also find jobs that aren't on LinkedIn. The setup offers more that fit your field:

- **Job sites:** Welcome to the Jungle, Wellfound, Built In and more.
- **Remote job boards:** Remote OK, Working Nomads, NoDesk, EU Remote Jobs and more.
- **Tech jobs:** Y Combinator, Hacker News, levels.fyi and more.
- **National job boards** in many European countries, Canada, Australia and New Zealand. In other countries, use the rest of the list.
- **Telegram channels** that post jobs.

To add any other site, paste the address of its search results page into Settings → Job sites. Many work without extra code.

## Cost

PostingWatch is free. You pay OpenRouter for the AI:

- The default model, GLM 5.3 FlashX, costs about $2.40 per 1,000 postings it reads. Your plain rules run first and drop most postings for free.
- You buy credit in advance and can set a spending limit. OpenRouter adds [a 5.5% fee, at least $0.80](https://openrouter.ai/docs/faq), to each card payment.
- To pay nothing, [turn the AI off](docs/settings.md#running-without-ai). Your plain rules, the ghost job warning and the duplicate check still work, but nothing checks the duties, the salary or where a remote job really hires.
- You can also [use an AI model on your own computer](docs/settings.md#using-your-own-ai-model).

## Privacy

- Your settings, keys and job history stay in the PostingWatch folder on your computer. Keys and the mail password are saved there unencrypted, so for email use [an app password](docs/settings.md#email-alerts), which you can delete at any time. There is no PostingWatch account or server, and no usage tracking.
- The postings, your filters and your description of the job go to OpenRouter, which passes them to the AI models: GLM from Z.ai, and two small ones from TypeSafe and Google for quick checks. You can change all three. OpenRouter [doesn't store them by default](https://openrouter.ai/docs/faq), and in its settings you can refuse AI companies that train on your data.

## Questions

**Can my LinkedIn account get banned?** PostingWatch searches LinkedIn without signing in, so your account isn't involved. The optional [LinkedIn job filter extension](docs/extension.md) is different: it hides jobs from companies you block, and others you've ruled out, while you're signed in. [LinkedIn doesn't allow extensions like this](https://www.linkedin.com/help/linkedin/answer/a1341387) and can restrict accounts that use them.

**Do the job boards allow this?** Some forbid automated reading in their terms. Whether you use PostingWatch on such a site is your decision. A site may also show a captcha or block you for a while. Site health shows which one, and you can remove it from your list.

**Do I have to log in anywhere?** No. A few boards, such as Arc and Y Combinator's Work at a Startup, show jobs only to members. If you want those, you log in once in PostingWatch's own browser.

## When something goes wrong

| Problem | What to do |
| --- | --- |
| No jobs under Sent | Open Dropped, find the most common reason, and loosen that filter. |
| Jobs stay under Pending | The AI isn't answering. Check your key and credit under Settings → AI settings, then press Run. |
| A job board gives no results | The board has probably changed its pages. Site health names it. Please [report it](https://github.com/asmyshlyaev177/postingwatch/issues). |
| A site asks for a login or a captcha | Open Site health and press the button next to the site. |

## More

[All settings](docs/settings.md) · [Commands, backups and data files](docs/running.md) · [How it's built](ARCHITECTURE.md) · [Contributing](AGENTS.md)

Made by [Aleksandr Smyshliaev](https://github.com/asmyshlyaev177). [MIT license](LICENSE).
