# Spectrum Review

Standalone TR spectrum review UI for saved DelayLim spectrum text files.

This module is intentionally separate from `delaystage` acquisition/control.
It does not add routes, links, or polling to the delay-stage API.

## Run

```bat
run_spectrum_review.bat
```

By default, the data root is the current directory used to launch the batch file.
To point at a VistaScan save folder, set `SPECTRUM_REVIEW_ROOT` first:

```bat
set SPECTRUM_REVIEW_ROOT=C:\path\to\vistascan\save\folder
run_spectrum_review.bat
```

Open:

```text
http://127.0.0.1:8775/review.html
```
