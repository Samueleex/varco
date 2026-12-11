# Folder 4: Padova

Google key: `GEMINI_API_KEY4` in `backend/.env` (or `GEMINI_API_KEY` in
`OrangePI/4/.env`). Padova came over from folder 3 (download already done, 20 m cell).

```
python3 OrangePI/4/run.py check                         # key, token, disk space, today's quota
python3 OrangePI/4/run.py all --city padova --limit 5    # try on a few images
python3 OrangePI/4/run.py loop                          # 24/7: keeps going on its own until done
python3 OrangePI/4/run.py stats
```

Data: `OrangePI/4/<city>/data/` (images in `images/`). Details in `../README.md`.
