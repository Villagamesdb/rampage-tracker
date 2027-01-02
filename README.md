# Rampage tracker

Finds rampages by Dota 2 pros in the last 60 hours, on every server region, in pubs and league matches,
using the OpenDota API. It scans only when you start it.

## Run it on GitHub

1. Once: in Settings, Pages, set Source to "GitHub Actions". On a free GitHub account this needs a public repository.
2. For each scan: press "Scan last 60 hours" on the page, or open Actions, "Scan for rampages". Then press
   Run workflow. You need to be signed in to GitHub with access to the repository. It covers the 60 hours before you press it.

The page updates when the scan ends, which can take an hour or more. Results of earlier scans are kept in the
`data` branch, which each run replaces, and stay available under the longer periods on the page.

## Run it on your computer

Needs Node.js 22.13 or newer. There is nothing to install and no API key is required.

    npm run scan    # scan the last 60 hours, save and exit
    npm start       # open the results at http://localhost:3000

To see results from GitHub on your computer, run `scripts/data-branch.sh restore` first.
To change settings, such as `HOURS`, copy `.env.example` to `.env`.

## How a scan works

1. One query returns every rampage in professional league matches.
2. The match list of every pro who played in the last 60 hours (about 2000) is read for multi-kills, pubs included.
   Pros who played league matches in the last 60 days go first. To check only those (about 250), choose
   "league pros only" when you press Run workflow, or set `PROS=league` on your computer.
3. Where a pro got 10+ kills but OpenDota hasn't parsed the replay, the scan requests that and waits for the
   result, highest kills first, until its calls run out.

## Limits

- Rampages are only known for parsed replays. The Steam API has no multi-kill data, so it isn't used.
- OpenDota allows 3000 free calls a day per internet address, about one full scan. GitHub's machines share
  addresses with other people, so a scan there may end early. The page shows how many pros were reached.
  To avoid this, add an OpenDota key as a repository secret named `OPENDOTA_API_KEY` (OpenDota bills for it).

## Maintenance

    npm test                   # run the tests
    npm run update-constants   # after a new hero or server is released
