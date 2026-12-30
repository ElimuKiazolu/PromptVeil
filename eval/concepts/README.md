# Concept-masking set

`generate.py` writes PromptVeil's labelled set for private topics (concept
masking): six fictional topics as a user would define them, sentences about
them, ordinary prompts, and the topics' subjects asked in general (labelled
as not about the user). Validation and evaluation use disjoint templates
and fillers. Output in `out/` (not committed); the calibration and its
results: `extension/scripts/calibrate-concepts.ts`,
`ml/calibration/concepts-results.md`.

    python generate.py
