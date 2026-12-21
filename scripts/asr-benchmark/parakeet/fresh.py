"""New wording to recheck the frozen rule. Voices are unchanged."""
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "beam"))
import pairs

pairs.PAIRS = [
    ("cat", "Excalidraw", "Open Excalidraw and draw a sleeping dog next to a {}.", "cat", "cap"),
    ("cat", "Excalidraw", "Please launch Excalidraw and sketch a red {}.", "cat", "cap"),
    ("noun", "Canva", "Open Canva then put a {} above the title.", "star", "car"),
    ("noun", "Figma", "Start Figma and draw a little {}.", "box", "fox"),
    ("noun", "Slack", "Open Slack and look for the message about the {}.", "sale", "sail"),
    ("noun", "Excel", "Launch Excel and highlight the {} column.", "first", "third"),
    ("app", None, "Open {} and find yesterday's work.", "Excalidraw", "Excel"),
    ("app", None, "Start {} then display the main menu.", "Excalidraw", "Excalibur"),
]
pairs.main(*map(Path, sys.argv[1:]))
