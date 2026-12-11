"""Folder 1: Venezia + Rovigo. Run from here or from any folder:

  python OrangePI/1/run.py            # everything: images, AI 1, AI 2, OSM network
  python OrangePI/1/run.py --help     # single steps and options
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from orangepi import main  # noqa: E402

if __name__ == "__main__":
    main(HERE)
