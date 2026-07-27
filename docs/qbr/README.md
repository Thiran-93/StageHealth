# SP QBR Dashboard — Training Doc Update Pack

## Goal

Update `SP_QBR_Dashboard_User_Guide` with the latest metric definitions and refresh screenshots if the Power BI report UI changed — **without changing the existing PPT theme**.

## Source files expected

| Asset | Expected name | Status in this cloud workspace |
|---|---|---|
| Updated definitions | Definitions Excel / CSV | **Present** — see `UPDATED_DEFINITIONS.*` |
| Training deck | `SP_QBR_Dashboard_User_Guide.pptx` | **Missing** (referenced at local path below) |
| Latest report | `SP QBR Dashboard Report` (`.pbix` / published report) | **Missing** |

Local path called out by requestor:

`C:\Users\U1121263\OneDrive - Sanofi\Desktop\cursor`

## Definitions included (24 metrics)

See `UPDATED_DEFINITIONS.md` for the full readable table. Columns:

- Metric
- Definition
- Data Source
- Business Rules

## How to finish the PPT / screenshot update

1. Upload `SP_QBR_Dashboard_User_Guide.pptx` into this workspace (e.g. `docs/qbr/`).
2. Upload the latest `SP QBR Dashboard Report` (`.pbix`) and/or export fresh page screenshots.
3. Run:

```bash
python3 scripts/update_qbr_user_guide.py \
  --pptx docs/qbr/SP_QBR_Dashboard_User_Guide.pptx \
  --definitions docs/qbr/UPDATED_DEFINITIONS.csv \
  --out docs/qbr/SP_QBR_Dashboard_User_Guide_UPDATED.pptx
```

The script updates definition text only and preserves slide masters / theme. Screenshots are replaced only when matching image files are supplied via `--screenshots-dir`.
