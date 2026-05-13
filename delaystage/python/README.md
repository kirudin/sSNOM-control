# Delay Stage Python Workspace

This folder is the new Python workspace for delay stage development.

## Purpose

- Keep new development separate from the original legacy folder.
- Test RS232 connection and basic device control on the new PC.
- Build small, clean modules before moving to JavaScript later.

## Folder Policy

- Legacy reference code stays in `../python-customized`.
- New code for this stage goes only in this folder.
- Do not edit legacy files unless we intentionally port something.

## Recommended Setup

From the workspace root:

```powershell
cd C:\Users\Supervisor\Desktop\modules_260415\delay-stage-python
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

## First Steps

1. Confirm the RS232 device appears as a COM port.
2. Run a small serial probe script from `scripts/`.
3. After communication is confirmed, start separating device-specific logic.

## Notes

- Current legacy serial examples live in `../python-customized/limotion_control.py`
  and `../python-customized/thorlab_BBD301_control.py`.
- We should treat those as references, not as the new project base.
