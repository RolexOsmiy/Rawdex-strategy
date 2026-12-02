# Modding Duchies & Crowns

Use the Windows version of Duchies & Crowns to test and publish mods. Format 2 adds unit models, artwork, sounds, balance rules, and scenarios built on the official maps. Format 1 building packs such as Timber Farm still work.

## Supported building targets

| Target ID | Building |
| --- | --- |
| `building.city` | City |
| `building.farm` | Farm |
| `building.sawmill` | Sawmill |
| `building.mine` | Mine |
| `building.weavery` | Weaving workshop |
| `building.port` | Port |

Each building model applies to that type across factions, maps, and upgrade levels. It changes the visual mesh. A pack can use separate rules to change costs, jobs, or production.

## Make your first mod

1. Copy the [Timber Farm example](../examples/mods/timber-farm). Give the copy a new folder name and set a unique `id` and display `name` in `mod.json`.
2. Export your replacement as a static GLB file. Put it in the mod folder and point the corresponding entry in `models` to it.
3. In the main menu, open **Mods** and click the button that opens the local mods folder. Copy your entire mod folder into `mods/` next to the game executable.
4. Select **Refresh list**, enable the mod, and load a map. Find or build the matching building and check the model at close zoom. Reload the map after enabling a different mod or changing its files.

Example package layout

```text
timber-farm/
  mod.json
  models/
    farm.glb
```

Example `mod.json`

```json
{
  "id": "timber-farm",
  "name": "Timber Farm",
  "formatVersion": 1,
  "models": {
    "building.farm": {
      "model": "models/farm.glb",
      "scale": 1
    }
  }
}
```

| Field | Rules |
| --- | --- |
| `id` | 1–80 characters. Use lowercase ASCII letters, digits, hyphens, and underscores. Keep it stable between releases. |
| `name` | Display name, up to 100 characters and non-blank. |
| `formatVersion` | Required. Use the number `1` for the original building-only format or `2` for expanded packs. |
| `models` | Each target has one model entry. Format 1 needs at least one building model. Format 2 needs at least one non-empty content section. |
| `model` | A path relative to the mod folder, up to 160 characters, ending in lowercase `.glb`. Use forward slashes and ASCII letters, digits, underscores, hyphens, or dots in each path component. Components cannot start or end with a dot. |
| `scale` | Optional. A number from `0.1` to `5`, inclusive. Defaults to `1`. |

Save `mod.json` as UTF-8. The manifest is limited to 64 KiB, and the loader rejects unknown fields. If several enabled mods replace the same type, the game uses the most recently enabled mod with a valid model for that type.

## Model export limits

- Export **binary glTF 2.0 (`.glb`)** with triangle meshes and one embedded geometry buffer. Keep the model static. Export the visible pose as geometry, apply any modifiers, and disable Draco or other required glTF extensions. The loader rejects skins, morph targets, and sparse accessors.
- Place the model origin at the centre of its footprint. Keep its base at **Y = 0** in the exported GLB. A width of about **10 model units** is a starting point for a farm. Check the footprint in game before adjusting `scale`.
- Each GLB is limited to **8 MiB** and **4,000 triangles** in the exported scene. The file may contain up to **128 nodes**, **128 meshes**, **512 accessors**, and **8 image entries**. Its GLB JSON chunk is limited to **256 KiB**. Each mesh may have up to **64 primitives**.
- Use opaque materials. The renderer reads base colour factors, vertex colours (`COLOR_0`), and embedded **PNG** base colour textures up to **1024 × 1024** using the first UV set (`TEXCOORD_0`). Bake any UV transforms into the mesh. Transparency, normal maps, metallic and roughness values, emission, and animation do not carry over.
- The loader samples textures into triangle colours when loading the map. Give important details such as roof trim and timber framing enough geometry to read clearly, and check the result against the triangle budget in game.

## Format 2 content

A format 2 manifest can combine any of these sections. See [Frontier Charter](../examples/mods/frontier-charter/mod.json) for a complete scenario and rules pack with no extra assets.

| Section | Contents |
| --- | --- |
| `models` | Building models plus `unit.infantry`, `unit.wagon`, `unit.merchant` and `unit.warship`. |
| `textures` | Target IDs mapped to local PNG paths. |
| `audio` | Cue IDs mapped to local WAV paths. |
| `rules` | Rule IDs mapped to bounded numeric values. |
| `scenarios` | Up to eight scenario definitions in the manifest. |

### Units, textures, and sounds

Unit GLBs use the same export settings as buildings. Keep unit models under **600 rendered triangles** after texture baking because the engine draws many copies per formation. Vertex colours or flat materials make that budget easier to meet. Set the origin at ground or water level and point the front toward positive X. Unit replacements are static meshes. Existing movement, formations, and unit markers still work.

`textures` accepts `terrain.ground`, `terrain.water`, `terrain.road`, `atlas.surface`, and `atlas.desk`. Use a PNG up to **2048 × 2048** and **4 MiB** per target. The ground and atlas surface textures cover the map, so align them with the base map. The atlas surface replaces the artwork under live political borders and labels. The road and water textures repeat.

`audio` accepts `city`, `grain`, `wood`, `iron`, `cloth`, `port`, `ship`, `unit`, `march`, `build`, `load`, `delivery`, `trade`, `recruit`, `victory`, `defeat`, `capture`, and `battle`. Use **16-bit PCM WAV**, mono or stereo, **8–48 kHz**, up to **10 seconds** and **2 MiB** per cue. The game's volume settings and cue playback limits apply.

### Rules

Rule IDs are flat keys such as `"production.grain.field": 14`. Unspecified values use the base game settings. When multiple enabled packs define the same key, the last enabled pack wins.

| Rule IDs | Accepted values |
| --- | --- |
| `cost.<building>` | 1–5000 gold |
| `jobs.<building>` | 0–1000 jobs for a level-one building. Accepts `armory` as well as building types other than `port`. |
| `production.<good>.<terrain>` | 1–200 units per minute before other modifiers. Use `field`, `forest`, or `mountain`. |
| `trade.<good>` | 1–100 gold per unit as the base price |
| `start.gold`, `start.rivalGold` | 25–10000 gold. Normal starting expenses still apply. |
| `start.population` | 200–1800 people per starting capital |
| `economy.tax`, `economy.growth`, `economy.vassalShare` | 0–300 gold per 1,000 residents, 0–4× growth modifier, 0.05–0.95 revenue share |
| `domain.duchy`, `domain.kingdom`, `domain.empire` | 1–40, 1–60, and 1–100 respectively, before map-size scaling |
| `military.recruitGold`, `military.recruitIron`, `military.recruitCloth` | 1–500 gold, 0–80 iron, 0–80 cloth |
| `military.upkeep`, `military.bridgeDefense` | 0–0.2 upkeep rate and 0–0.65 damage reduction |
| `military.shipGold`, `military.shipWood`, `military.shipIron` | 1–3000 gold, 0–400 wood, 0–400 iron |
| `ai.pace` | 0.35–2.5× modifier to rivals' starting strategy pace |
| `victory.economicShare` | 0.1–1.5 of the rivals' combined treasury and positive monthly income |
| `victory.tradeHold`, `victory.diplomaticHold`, `victory.minTime` | 30–1800, 30–1800, and 30–3600 simulation seconds respectively |
| `victory.stability`, `victory.baseIncome`, `victory.turnover` | 30–100 stability, 10–5000 base income, 50–50000 trade turnover |
| `victory.partners`, `victory.allies` | 1–10 realms, capped by the number of eligible opponents |

Use integer values except for multipliers, rates, and shares. In these keys, the building names are `city`, `grain`, `wood`, `iron`, `cloth`, and `port`. Goods are `grain`, `wood`, `iron`, and `cloth`. A rules section applies to any new campaign started with the pack enabled.

### Scenarios and saves

Use `baltic` or `mediterranean` as a scenario's `base`. Set its `id`, `title`, and `startDate`, and optionally its `subtitle`. Use `era: "BCE"` for dates before the Common Era. The `regions` object can replace city and duchy names by their existing region keys. The `starts` list defines recommended capitals and preferred rivals using those same keys. Each recommendation takes `region`, `title`, `brief`, and an optional `rivals` array. Use plain text in titles, descriptions, and names. The map selector lists each enabled scenario as a separate entry.

Scenarios reuse the selected official map's terrain, borders, and roads. Custom geometry and scripts are outside the current format. Saves retain the scenario and rules they started with. Models, textures, and sounds come from the currently enabled visual packs. Steam achievements are available in standard campaigns with standard rules, including campaigns using cosmetic packs.

## Publish to Steam Workshop

1. Launch the Steam-connected Windows build and open **Mods**. Find your local mod and select **Publish to Workshop**.
2. Enter the title, description, tags, and visibility. The default visibility is **Private**. The uploader accepts up to 10 comma-separated tags of up to 40 printable ASCII characters each.
3. Choose a **PNG or JPG cover image smaller than 1 MiB** for the first upload. Steam Workshop stores the cover separately from the model files. The Workshop content contains `mod.json` and the GLB, PNG, and WAV files it references.
4. If Steam asks you to accept the Workshop agreement, open it from the form, accept it in Steam, and submit again.
5. To update the item, edit the files in the local mod folder and select **Update Workshop item**. Keep the manifest ID stable. The game can recover the link from your Steam publications if the local `.workshop-<AppID>-<SteamID>.json` record is missing. For older uploads, it looks for a single publication with the same title as the manifest name. After the first successful upload, you can leave the cover field empty to keep the current image.

To install a Workshop mod, subscribe in Steam and wait for its download. Open **Mods**, select **Refresh list**, enable the mod, and load a map.

The game stores the enabled list and its order on disk and syncs it through Steam Cloud. On another PC using the same account, Steam downloads the subscribed items and the game restores their enabled state. If an enabled Workshop item is missing, the game requests it from Steam. You can disable a pending item in **Mods** to start a new campaign while it downloads. Disabling a mod in the game keeps its Steam subscription. Unpublished local mods require their files to be copied to the new PC.

An enabled rules pack disables achievements for new campaigns. The Mods menu identifies the pack by name. Scenario-only packs disable achievements when you start one of their scenarios. Cosmetic packs containing only models, textures, and audio allow achievements.

If the Workshop page was created but the files were not uploaded, open the form from the same local folder to reuse its saved Workshop ID. For app administrators, **Enable ISteamUGC for file transfer** and a Steam Cloud quota for cover images must be configured and published for App ID **5780120**. [Steamworks Workshop implementation guide](https://partner.steamgames.com/doc/features/workshop/implementation).
