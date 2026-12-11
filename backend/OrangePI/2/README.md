# Folder 2: Belluno + Verona

Google key: `GEMINI_API_KEY2` in `backend/.env` (or `GEMINI_API_KEY` in
`OrangePI/2/.env`). Starts with Belluno, the smallest city.

```
python3 OrangePI/2/run.py check                         # key, token, disk space, today's quota
python3 OrangePI/2/run.py all --city belluno --limit 5   # try on a few images
python3 OrangePI/2/run.py loop                          # 24/7: keeps going on its own until done
python3 OrangePI/2/run.py stats
```

Data: `OrangePI/2/<city>/data/` (images in `images/`). Details in `../README.md`.
