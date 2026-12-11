# Folder 3: Vicenza

Google key: `GEMINI_API_KEY3` in `backend/.env` (or `GEMINI_API_KEY` in
`OrangePI/3/.env`). Padova moved to folder 4.

```
python3 OrangePI/3/run.py check                         # key, token, disk space, today's quota
python3 OrangePI/3/run.py all --city vicenza --limit 5   # try on a few images
python3 OrangePI/3/run.py loop                          # 24/7: keeps going on its own until done
python3 OrangePI/3/run.py stats
```

Data: `OrangePI/3/<city>/data/` (images in `images/`). Details in `../README.md`.
