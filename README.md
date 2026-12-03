# fx-yields-2y

Daily 2-year government bond yields for eight currencies, collected from official central bank and treasury
sources and published as a plain CSV file, updated twice a day by GitHub Actions.

**CSV:** https://raw.githubusercontent.com/danielprudhomme/fx-yields-2y/main/yields2y.csv

## Files

| File | Content |
|---|---|
| `yields2y.csv` | `YYYY.MM.DD;USD;EUR;GBP;AUD;NZD;CAD;JPY;CHF`, one row per calendar day since 2006-01-01. Each cell is the last value observed on or before that day, carried at most 7 days (10 days for AUD and NZD), otherwise empty. Yields in percent. Dates are UTC observation dates: a row is complete only the next day. |
| `yields2y.json` | `{ "USD": [["YYYY-MM-DD", yield], …], … }`, observations only, one per line. |

## Sources

| Currency | Source | Series |
|---|---|---|
| USD | Federal Reserve Bank of St. Louis (FRED) | DGS2, 2-year Treasury constant maturity |
| EUR | Deutsche Bundesbank | 2-year Bund, Svensson method |
| GBP | Bank of England | Nominal government spot curve, 2 years |
| AUD | Reserve Bank of Australia | F2, FCMYGBAG2D (since 2013-09, weekly publication) |
| NZD | Reserve Bank of New Zealand | B2 daily, 2-year government bond (manual upload, see below) |
| CAD | Bank of Canada (Valet) | BD.CDN.2YR.DQ.YLD, 2-year benchmark |
| JPY | Ministry of Finance Japan | JGB 2-year |
| CHF | Swiss National Bank | rendeiduebd, 2 years (monthly publication) |

The data belong to their publishers and are subject to their terms of use.

## NZD

The RBNZ website blocks automated downloads, so the NZD file is uploaded by hand, about once a week:

1. Download the B2 daily file in a browser:
   https://www.rbnz.govt.nz/-/media/project/sites/rbnz/files/statistics/series/b/b2/hb2-daily.xlsx
   (if the link moves: https://www.rbnz.govt.nz/statistics/series/exchange-and-interest-rates/wholesale-interest-rates, daily file).
2. Rename it with the download date, for example `hb2-daily-2026-12-03.xlsx`.
3. On GitHub, open the `manual/` folder, choose **Add file › Upload files**, drop the file and commit.

The commit starts the workflow, which updates the CSV within a few minutes. The most recent file by the date in its
name is used; older files can be deleted. Without an upload for 10 days, the NZD column becomes empty and the
scheduled runs fail, which makes GitHub send an email.

## Running locally

Node.js 18 or later, no dependencies:

```sh
node fetch-yields.cjs [--out=<dir>] [--nzd=<xlsx file or dir>] [--ea=<copy of the csv>]
```

Exit code 1 when a source fails or when USD, EUR, GBP, AUD, NZD or CAD is stale. A failed source keeps its previous
values.
