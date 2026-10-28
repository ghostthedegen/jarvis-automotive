# JARVIS generic component illustrations

These assets are AI-generated technical illustrations, not photographs, OEM drawings, verified fitment references or installation diagrams.

## Integration for Claude Code

Load `/images/diagnostics/demo/manifest.json` and read its `images` array. `file_path` is the repository path; `public_url` is the URL to display. Match explicit component names and `search_tags` within the explanation. Tags are candidates, not proof that a pictured design fits a vehicle.

Require `status: ready` and select only for a generic component explanation. Check `matching.allowed_intents` and `matching.excluded_intents` before ranking tags. For exact BMW or other vehicle component locations, OEM diagrams, connector pinouts, fitment, dimensions or repair instructions, return no generic image as verified evidence. Vehicle context in the conversation does not make these illustrations vehicle-specific. Fault codes and symptoms alone are insufficient to identify a component or choose an image.

Use `alt_text` and show `display_label` alongside the image, including at thumbnail sizes. Preserve the embedded AI caption; use contain sizing so the complete component and caption remain visible. Do not present a generic illustration as a diagnosed failed part. Read each record's `known_limitations` and `variant` before describing visible details.

`generation-prompts.json` preserves the exact prompt set and generation method. No application integration is performed by this asset package.
