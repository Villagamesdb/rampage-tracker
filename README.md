# Rampage tracker

Finds rampages by Dota 2 pros on every server region, in pubs and league matches, using the OpenDota API.

## Run it

Needs Node.js 22.13 or newer. There is nothing to install and no API key is required.

    npm start

Then open http://localhost:3000. Leave it running: it keeps scanning and stores results in `data/rampages.db`.
To change settings, copy `.env.example` to `.env`.

### Or scan on a schedule

    npm run scan    # scan once (up to 600 calls, about 11 minutes), save and exit
    npm run view    # open the page without scanning

Every 6 hours fits the free tier. Scans continue where the last one stopped. Use your own folder path below.

Mac or Linux, in `crontab -e` (use the full path from `which npm` if cron can't find it):

    0 */6 * * * cd /path/to/rampage-tracker && npm run scan >> scan.log 2>&1

Windows, in Command Prompt:

    schtasks /create /tn "Rampage scan" /sc hourly /mo 6 /tr "cmd /c cd /d C:\path\to\rampage-tracker && npm run scan"

The computer has to be on at scan time. A missed scan is caught up by the next one, as long as they
aren't more than a few days apart: replays that still need parsing expire after about a week.

### Or let GitHub run it

`.github/workflows/scan.yml` scans every 6 hours and publishes the page with GitHub Pages.

1. In the repository, open Settings, Pages and set Source to "GitHub Actions".
   On a free GitHub account this needs a public repository. Without Pages, scans still run and save;
   to see the results on your computer, run `scripts/data-branch.sh restore` and then `npm run view`.
2. Open Actions, "Scan for rampages", Run workflow. After that it runs by itself.

Results are kept in the `data` branch, which each run replaces. GitHub's machines share internet addresses, so
other people can use up OpenDota's free allowance for that address and a scan may end early. The next one continues.
To avoid that, add an OpenDota key as a repository secret named `OPENDOTA_API_KEY` (OpenDota bills for it).

## How it finds them

1. **League matches:** one hourly query returns every rampage in professional league games.
2. **Pubs:** each pro's match list is read for multi-kills, on all servers and modes. Pros who played
   league matches in the last 60 days go first, then whoever played most recently.
3. **Live games:** checked every 5 minutes. A pro seen playing is rescanned about 20 minutes after they were last seen live.
4. **Unparsed replays:** if a pro got 10+ kills and OpenDota hasn't parsed the replay, the app requests it and checks back.

## Limits

- Rampages are only known for parsed replays. The Steam API has no multi-kill data, so it isn't used.
- Free tier: 3000 calls a day. The list has about 5800 pros, so the first full pass takes several days.
  An OpenDota key plus a higher `DAILY_BUDGET` speeds it up, but OpenDota bills for keyed calls.
- On the free tier a pro's rampage in a pub with fewer than 10 kills can be missed. Set `PARSE_MIN_KILLS=5` to
  widen the net, at the cost of more calls.
- Replays disappear from Valve after about a week, so older unparsed matches can't be recovered.

## Maintenance

    npm test                   # run the tests
    npm run update-constants   # after a new hero or server is released
