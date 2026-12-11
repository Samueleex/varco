# Folder 1: Rovigo + Venezia

Google key: `GEMINI_API_KEY1` in `backend/.env` (or `GEMINI_API_KEY` in
`OrangePI/1/.env`). Starts with Rovigo, the smallest city.

```
python3 OrangePI/1/run.py check                         # key, token, disk space, today's quota
python3 OrangePI/1/run.py all --city rovigo --limit 5    # try on a few images
python3 OrangePI/1/run.py loop                          # 24/7: keeps going on its own until done
python3 OrangePI/1/run.py stats
```

Data: `OrangePI/1/<city>/data/` (images in `images/`). Details in `../README.md`.
