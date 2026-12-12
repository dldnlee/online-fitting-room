# 3D body/avatar and web-rendering layer for a measurement-driven virtual try-on widget (state as of December 2026)

Method notes for the report writer: all web searches were generic technology queries. Several vendor pages (meshcapade.com, Notion licence page, bundlephobia for non-three packages) blocked direct fetch (HTTP 403/429), so some figures come from a search-engine summary of those pages and are flagged "secondary read". Items older than 2025, vendor-marketing claims and unverified claims are flagged inline. Estimates of effort and cost in "Inferences" sections are mine, not sourced.

---

## 1. Which parametric body models are usable commercially in 2026, under what licence, and can they be driven by tape-measure inputs?

### Takeaway
SMPL / SMPL-X / STAR / GHUM are research-licensed; commercial use of SMPL needs a paid licence (sold via Meshcapade historically, with Max Planck Innovation taking licensing over directly from Feb 2026) and is patent-encumbered. The clean commercial options are MakeHuman/MPFB (CC0 assets, GPL/AGPL tooling), NAVER LABS Anny (Apache 2.0, built on MakeHuman assets, with one non-commercial caveat), and Meta's MHR (Apache 2.0). Rocketbox (MIT) is a fixed-character library, not a shape model. None of the statistical models take cm girths natively; all need a measurement-to-shape step (see section 2).

### Cited Findings

**SMPL / SMPL-X (Max Planck)**
- Model licence permits only non-commercial scientific research (plus non-commercial education/artistic projects). Quote: "Any other use, in particular any use for commercial purposes, is prohibited." The prohibition explicitly includes "incorporation in a commercial product, use in a commercial service". It also "prohibits the use of the Software to train methods/algorithms/neural networks/etc. for commercial use", bars redistribution/sub-licensing and reverse engineering. Commercial contact on the page: smpl@max-planck-innovation.de; page also says it is "available for commercial licensing through Meshcapade.com". — [SMPL model licence](https://smpl.is.tue.mpg.de/modellicense.html)
- The SMPL FAQ says: "For commercial uses, please contact" sales@meshcapade.com. It does not state prices or address training-use or end-user-display questions. — [SMPL FAQ](https://smpl.is.tue.mpg.de/faq.html)
- Licensing change: on 18 Feb 2026 Max Planck announced Epic Games acquired Meshcapade, and Max Planck Innovation "will now directly take over the licensing of the SMPL technology"; core technology stays available to existing and new customers. The article does not give commercial terms or prices. — [Max Planck Society](https://www.mpg.de/26082348/max-planck-spin-off-draws-epic-games-to-tuebingen). Meshcapade's consumer editor "Meshcapade Me" reportedly shut down 18 Apr 2026 (single secondary report, not confirmed from a primary source) — [search-result summary citing 80.lv / yelzkizi](https://80.lv/articles/ai-motion-capture-startup-meshcapade-now-part-of-epic-games)
- Commercial price list (secondary read; two Meshcapade pages disagree): Avatar Tech page lists commercial Micro EUR 2,000/yr, SME EUR 10,000/yr, Enterprise on request; R&D EUR 600 / 3,000, and says it "requires SMPL licence" — [Meshcapade Avatar Tech](https://meshcapade.com/assets/avatar-tech). The Body Models page reportedly lists commercial Micro EUR 1,500/yr and SME EUR 25,000/yr (R&D EUR 0 / 7,500); tiers use EU company-size definitions, bigger companies are "Enterprise" on request — [Meshcapade Body Models (SMPL)](https://meshcapade.com/assets/body-models). A Notion licence page ("The SMPL Model Licenses") has garbled/conflicting figures (EUR 1,500 Micro, EUR 32,500 SME, SME defined as <=250 employees and <=EUR 50M turnover) — [Notion page](https://meshcapade.notion.site/The-SMPL-Model-Licenses-2144560e54388085af5eff111fcdf266). Treat all as unreconciled; obtain a written quote.
- A free, narrower option exists: "SMPL-Body" is CC BY 4.0 but "excludes the shape blendshapes" (keeps mesh, skeleton, pose and dynamic blendshapes), so it cannot do shape-from-measurements. The same page states the SMPL-Model specification is covered by a granted US patent and pending European/international applications owned by the Max Planck Society. — [SMPL-Body licence](https://smpl.is.tue.mpg.de/license.html)

**STAR**
- Distributed under a non-commercial scientific research licence; repo says commercial licensing contact is ps-license@tue.mpg.de, while the project page gives sales@meshcapade.com (contact conflict; unresolved). — [STAR GitHub](https://github.com/ahmedosman/STAR); [STAR project page](https://star.is.tue.mpg.de/)

**GHUM / GHUML (Google)**
- CVPR 2020 paper: GHUM has 10,168 vertices, GHUML(ite) 3,194; "available for research". No commercial licence found. — [CVPR 2020 paper page](https://openaccess.thecvf.com/content_CVPR_2020/html/Xu_GHUM__GHUML_Generative_3D_Human_Shape_and_Articulated_Pose_CVPR_2020_paper.html). Google holds a granted patent family titled "Generative nonlinear human shape models" — [US12249030B2](https://patents.google.com/patent/US12249030). (Google's Apache-2.0 "GNM" repo is a head model, not GHUM.)

**NAVER LABS Anny (exists; released Nov 2025)**
- Licence: "The Anny body model and its code are released under the Apache 2.0 license." — [Anny paper, arXiv 2511.03589v2](https://arxiv.org/html/2511.03589v2). NAVER LABS Europe blog says it can be used with no registration or gated downloads — [NAVER LABS Europe blog](https://europe.naverlabs.com/blog/anny-a-free-to-use-3d-human-parametric-model-for-all-ages/)
- Repo licence breakdown: code Apache 2.0; `data/mpfb2` (MakeHuman-derived assets) CC0 1.0; `data/faceunits01` CC0; `data/soma` Apache 2.0; the "smplx" topology option "can be downloaded for non-commercial use only", and a full install pulls non-free dependencies via the `smpl` extra. README does not mention measurement fitting, vertex count, or glTF export (only a .ply example). — [github.com/naver/anny](https://github.com/naver/anny)
- Parameterisation: continuous phenotype params in [0,1] (age, gender, height, weight, muscle, proportions; paper mentions 267 phenotype params in total), local changes in [-1,1] (e.g. stomach-pregnant), facial actions, per-bone pose; each phenotype sets weights for piecewise-multilinear interpolation between prototype blendshapes. Base mesh 13,718 vertices / 13,710 quads, 163-bone default rig in the paper (README says default `anny` rig has 104 bones); coarser 1,229-vertex mesh. Scan-free, built on MakeHuman assets and calibrated to WHO growth standards/BMI. Fit error to scans reported in millimetres (2.4 mm adult, 2.7 mm children point-to-mesh). Runtime about 49 ms vs 4 ms for SMPL-X per single person in PyTorch. Limitations: no clothing, phenotype labels are "artists' stereotypes". — [arXiv 2511.03589v2](https://arxiv.org/html/2511.03589v2); [github.com/naver/anny](https://github.com/naver/anny)

**MakeHuman / MPFB (CC0 assets)**
- "All core assets are shared under Creative Commons, CC0"; no payment, copyright notice or attribution needed. Source code: MPFB under GPL, MakeHuman under AGPL. Page does not itself answer "can I sell models made with MakeHuman" or cover third-party packs. — [MakeHuman licence page](https://static.makehumancommunity.org/about/license.html)
- MPFB Blender extension is GPL-3.0-or-later — [Blender Extensions: MPFB](https://extensions.blender.org/add-ons/mpfb/). Some asset packs are CC-BY, not CC0 (e.g. system eye materials, several animal packs); check per pack — [MakeHuman asset packs](https://static.makehumancommunity.org/assets/assetpacks/index.html)
- MakeHuman's Measure tab has sliders for bust, under-bust, waist and hips circumference, nape-to-waist, etc. — [MakeHuman Measure subtab walkthrough (community blog)](https://howtomakehuman.blogspot.com/2021/07/the-makehuman-modelling-measure-subtab.html). MB-Lab (Blender add-on from the same lineage) documents measure definitions such as chest/waist/buttock girth mapped to morphs — [MB-Lab measures file docs](https://mb-lab-docs.readthedocs.io/en/latest/measures_file.html). I could not confirm whether either solves directly for target cm values.

**Meta MHR (Momentum Human Rig) / ATLAS**
- README: "MHR is licensed under the Apache Software License 2.0." Contents: 45 identity params (first 20 body shape, next 20 head, last 5 hands), 204 pose params, 72 FACS-style facial blendshapes, 7 LODs (LOD 0-6), FBX rig with identity and expression blendshapes, TorchScript model, PyTorch differentiable inference, a glTF export tool (poses/animations) and an SMPL/SMPL-X conversion tool. Vertex count not stated on the page. — [github.com/facebookresearch/MHR](https://github.com/facebookresearch/MHR). Paper: builds on ATLAS and separates skeleton from shape — [MHR paper](https://arxiv.org/html/2511.15586v3)
- ATLAS licence not confirmed in my sources (project page says ATLAS is integrated into MHR) — [ATLAS ICCV 2025](https://openaccess.thecvf.com/content/ICCV2025/html/Park_ATLAS_Decoupling_Skeletal_and_Shape_Parameters_for_Expressive_Parametric_Human_ICCV_2025_paper.html). SAM 3D Body weights (which use MHR) are under a separate Meta "SAM License" per a Hugging Face mirror card — [HF mirror card](https://huggingface.co/LibreYOLO/LibreSAM3DBodyh-mesh)

**NVIDIA SOMA-X (wrapper/unifier)**
- v0.3.0, Apache 2.0, "ready for commercial use"; maps SMPL, SMPL-X, MHR, ANNY and SOMA-shape identities onto a shared topology and a 77-joint skeleton with common LBS; lists a "GarmentMeasurements" identity backend (not explained). SMPL terms are not covered by SOMA's licence. — [HF: nvidia/SOMA-X](https://huggingface.co/nvidia/SOMA-X)

**Microsoft Rocketbox**
- 115 rigged avatars; relicensed to MIT (Microsoft's repo states December 2020; a mirror says November 2020). They are fixed characters (not a statistical shape space), so measurement driving would mean authoring your own blendshapes or non-uniform scaling. — [github.com/microsoft/Microsoft-Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox)

**Ready-made avatar creators that disappeared (relevant risk signal)**
- Ready Player Me shut down its public avatar platform and developer APIs on 31 Jan 2026 after Netflix acquired it (announced Dec 2025) — [TechCrunch, 19 Dec 2025](https://techcrunch.com/2025/12/19/netflix-acquires-gaming-avatar-maker-ready-player-me/); [Genies shutdown guide](https://genies.com/blog/ready-player-me-shutdown). Avatar SDK's blog (self-interested competitor) also says Union Avatars shut down — [Avatar SDK, 31 Aug 2026](https://avatarsdk.com/blog/2026/08/31/avatar-platforms-2026-whos-alive-whos-gone/)

### Summary table (licence / shape control / measurement-drivable)
| Model | Licence for a commercial B2B widget | Shape parameterisation | Native cm-measurement input? |
|---|---|---|---|
| SMPL / SMPL-X | Non-commercial; paid commercial licence (MI/Meshcapade, price unreconciled); patent | 10-300 PCA betas | No; needs regression/optimisation |
| STAR | Non-commercial; commercial via MPI | PCA betas | No |
| GHUM/GHUML | Research only found; Google patent | Learned latent | No |
| MakeHuman/MPFB | Assets CC0; tools GPL/AGPL | Linear morph targets plus macro (age/gender/weight/etc.) modifiers; Measure sliders | Closest to native (circumference sliders exist) |
| Anny | Apache 2.0; avoid smplx topology data | Phenotype [0,1] + local changes | No (not in README) |
| MHR | Apache 2.0 (verify LICENSE and weights) | 20 body-shape identity params (+head/hands) | No |
| Rocketbox | MIT | None (fixed characters) | No |

### Inferences
- For a commercial widget with a small team, the licence-clean ranking is: MPFB/MakeHuman CC0 targets (zero fee, explicit CC0, linear morph targets map 1:1 to glTF morph targets) > MHR or Anny (Apache 2.0, more statistically realistic or lifespan-wide, but PyTorch-first and need a baking step) > SMPL family (fees, patent, and a licence that bars training methods for commercial use).
- Anny's "smplx" topology option is a trap: if the build pipeline pulls the `smpl` extra, non-commercial data could enter the product. Use only the `mpfb2` topology and audit the install.
- The SMPL commercial route also carries counterparty risk in 2026 (licensing moving from Meshcapade to Max Planck Innovation; Meshcapade now part of Epic), and the price list on Meshcapade's own pages is inconsistent. Do not budget on EUR 2,000/yr.
- Because Anny and MHR rely on blend-shape structure, a measurement-fitting loop can be computed offline in Python and shipped to the browser as a handful of precomputed glTF morph targets. Anny's multilinear (not linear) interpolation needs corner blendshapes baked; this is more work than MPFB's linear targets (my reading of the paper's description, not tested).

### Gaps
- Exact current Meshcapade/Max Planck Innovation commercial licence text and price (blocked pages; conflicting figures). Whether the licence covers a SaaS widget that only serves pre-baked meshes to end users, and what the patent means for a baked-mesh output, is not answered by any source I found.
- MHR LICENSE file text and whether the shipped weights/ATLAS data carry additional terms were not read directly; Apache 2.0 is from the README only.
- MPFB FAQ answer on selling models and per-asset licences for any pack beyond core not retrieved.
- Not researched: DAZ Genesis, Reallusion Character Creator, Unreal MetaHuman licence, MB-Lab licence (AGPL claimed but unverified), CAESAR/ANSUR dataset licences.
- What SOMA-X's "GarmentMeasurements" backend is: no source found.

---

## 2. How do products map measurements (cm) to body shape, and what accuracy (chest/waist/hip within ~1 cm) is realistic?

### Takeaway
Published regressions from circumferences to SMPL-X shape give girth errors of roughly 13-20 mm MAE even with exact height, weight and chest/waist/hip inputs, so statistical regression alone does not reach 1 cm. Hitting +/-1 cm requires optimisation or a closed measure-and-correct loop against the same girth definition on the rendered mesh. Real-world input noise (tape or smartphone) is itself around 0.5-2 cm.

### Cited Findings
- SHAPY (CVPR 2022) maps height, weight and chest/waist/hip circumferences (measured on a T-pose mesh with a virtual caliper) to SMPL-X betas using least-squares regression trained on CAESAR, separate per gender (polynomial regression for attribute models). On CAESAR test meshes (male, MAE in mm): H+W+C inputs give height 5, chest 20, waist 14, hips 13, per-vertex P2P20K 7.3 mm; adding linguistic attributes gives 16 / 13 / 13; height-only gives chest 81 and waist 102; circumference-only gives height 59. Female H+W+C gives chest 14, waist 13, hips 14. The authors note many body shapes share the same measurements. — [SHAPY paper (ar5iv)](https://ar5iv.arxiv.org/html/2206.07036)
- Measurement-from-fit baseline: fitting an SMPL template to scans (NOMO3D, 194 male / 181 female) and then reading circumferences gave MAE: chest 14.3 mm (male), bust 12.0 (female), natural waist 12.8 / 12.0, hip 8.8 / 8.9, mean over all measures 7.8 / 9.7 mm; success rates against ANSUR tolerances were 57-73% for those girths. (2019 paper; older.) — [Tampere / arXiv 1911.00694](https://ar5iv.labs.arxiv.org/html/1911.00694)
- A 2024 method (A2B) learns the mapping from anthropometric measurements to SMPL-X-type shape params to improve mesh estimation; abstract gives no circumference errors (only MPJPE improvement of over 30 mm). — [arXiv 2409.17671](https://arxiv.org/abs/2409.17671)
- An open-source routine to compute measurements on an SMPL mesh exists — [SMPL-Anthropometry measurement_definitions.py](https://www.github.com/DavidBoja/SMPL-Anthropometry/blob/master/measurement_definitions.py) (the SMPL model licence still applies to anything built on SMPL).
- Anny reports millimetre-level mesh-fit error to 3D scans, not measurement-driven results — [arXiv 2511.03589v2](https://arxiv.org/html/2511.03589v2)
- MakeHuman and MB-Lab expose circumference-based measure controls (see section 1 links), the "morph-target blending authored in Blender" family.
- Input-side noise: ISO 20685-1:2018 defines the evaluation protocol for scan-derived measurements vs tape; numeric tolerances are paywalled — [ANSI preview](https://webstore.ansi.org/preview-pages/ISO/preview_ISO+20685-1-2018.pdf). A 2021 Ergonomics study found only one of the industry-standard measurements met ISO 20685 in industry practice — [Ergonomics 2021 abstract](https://informahealthcare.com/doi/full/10.1080/00140139.2021.1931473)
- Smartphone/app accuracy examples: two apps against tape on 115 participants gave waist/hip precision errors of 0.5-1.9 cm — [British Journal of Nutrition study](https://www.cambridge.org/core/services/aop-cambridge-core/content/view/49AFA085C23914A64D2B89CBBD8C8BD8/S0007114523000090a.pdf/evaluation-of-automated-anthropometrics-produced-by-smartphone-based-machine-learning-a-comparison-with-traditional-anthropometric-assessments.pdf); a 3D-avatar app reported technical error of measurement about 0.5 cm (0.9%) for circumferences — [Frontiers in Medicine 2024](https://www.frontiersin.org/articles/10.3389/fmed.2024.1485450/full); image-based estimation errors about 5.16% waist, 4.58% hip — [PMC11480043](https://pmc.ncbi.nlm.nih.gov/articles/PMC11480043/); one app agreed well on waist-to-hip ratio but poorly on individual circumferences — [PubMed 33138133](https://pubmed.ncbi.nlm.nih.gov/33138133/)

### Inferences
- Four approaches, in order of fit to this product: (1) closed-loop optimisation on a small set of morph weights (girth is nearly linear in morph weights for small deltas, so a precomputed girth Jacobian plus least squares/a few Gauss-Newton steps in TypeScript can match chest/waist/hip to well under 1 cm of the target on the mesh itself); (2) regression to latent shape (SMPL-X/MHR/Anny style), useful as a prior or initial guess but error floor is 13-20 mm per SHAPY's numbers; (3) hand-authored Blender morph targets (MakeHuman style), same runtime as (1) with full artistic control; (4) neural measurement-to-shape (A2B style), not needed for 8 inputs.
- A 1 cm claim should be defined as "rendered-mesh girth equals entered girth at the same slicing planes", not "matches the user's true body". Eight inputs under-determine shape (SHAPY: many shapes share the same measurements), so the free dimensions (torso depth vs width, posture, muscle) need a prior or sane defaults. The existing ellipse mannequin has exact girth by construction (perimeter of each ellipse), so the new pipeline should reproduce that property via the solver and keep a regression test over a grid of inputs.
- Tape-entered input noise (0.5-2 cm in the cited studies) is as large as the target accuracy, so UX (measurement guidance, plausibility checks across chest/waist/hip) matters as much as solver precision.

### Gaps
- No source reports a production vendor's measured chest/waist/hip error for a measurement-driven (not photo-driven) 3D avatar. Vendor accuracy claims were not found in primary form.
- Numeric tolerance values from ISO 20685-1 are paywalled; not retrieved.
- No error figure found for MakeHuman/MB-Lab measure sliders or for Anny/MHR measurement fitting.
- SHAPY numbers are on SMPL-X synthetic CAESAR meshes with CAESAR-trained mappings (CAESAR is North American/European subjects); no data found on Korean body-shape populations (Size Korea national survey was not researched).

---

## 3. Web rendering stack: Three.js, react-three-fiber, Babylon.js, PlayCanvas, model-viewer; bundle size, morph/skinning on mid-range phones, WebGPU readiness, glTF delivery

### Takeaway
Three.js (already in use) remains the smallest and most widely supported choice and is mature enough for a widget; WebGPU is shipping in all major browsers (with WebGL2 fallback in Three.js) but is not needed for a single skinned/morphing body. The real risks for mid-range phones are the number of active morph targets and GPU-specific WebGL2 morph bugs, so keep targets few. Ship glTF with meshopt (handles morph data) plus KTX2 textures.

### Cited Findings

**WebGPU status (late 2026)**
- web.dev (25 Nov 2025): Chrome/Edge since 113 on Windows, macOS, ChromeOS; Chrome Android since 121 on Android 12+ with Qualcomm or ARM GPUs; Firefox since 141 on Windows and 145 on macOS Apple Silicon (macOS Tahoe 26); Safari 26 on macOS/iOS/iPadOS/visionOS; Linux and Firefox Android "in progress". — [web.dev](https://web.dev/blog/webgpu-supported-major-browsers)
- A 2026 Three.js summary (secondary, blog) adds: Firefox enabled on all Apple-Silicon macOS since v147, Chrome Linux since v144 (Intel) and v147 (NVIDIA/Wayland), Linux/Android Firefox still behind a flag, and advises testing target devices; it also cites forum reports of WebGPURenderer being slower than WebGLRenderer in some scenes. — [Utsubo: Three.js in 2026](https://www.utsubo.com/blog/threejs-2026-what-changed)
- Samsung Internet / Korean-market Android WebGPU status: no source found (see Gaps).

**Three.js**
- Latest release in my fetch: r187 (30 Oct 2026); r186 (24 Sep), r185 (1 Jul), r184 (16 Apr). Release notes list WebGPURenderer and WebGL backend work, plus tree-shaking improvements (r186 removed top-level side effects; r187 improved tree-shaking of unused classes). — [three.js releases](https://github.com/mrdoob/three.js/releases)
- WebGPURenderer uses WebGPU by default with automatic WebGL 2 fallback; r184 added a TSL/node-material compatibility layer on WebGLRenderer — [Utsubo](https://www.utsubo.com/blog/threejs-2026-what-changed). The official manual describes WebGPU backend by default and WebGL2 fallback (retrieved only via search snippet; direct fetch of the manual page returned 404) — [three.js manual: WebGPURenderer](https://threejs.org/manual/en/webgpurenderer). A forum post says the fallback is a separate renderer path, not WebGLRenderer internally, and that compute features cannot be relied on in the fallback — [three.js forum](https://discourse.threejs.org/t/webgpurenderer-forcewebgl-true-vs-webglrenderer/87805/2). Status claims conflict: several 2026 blogs call it production-ready; a forum thread (undated) calls it experimental. Unresolved.
- Bundle size: Bundlephobia for three@0.187.0 reports 742,263 B minified / 185,679 B gzip for the full package (upper bound; app builds tree-shake) — [Bundlephobia API](https://bundlephobia.com/api/size?package=three@0.187.0). A LogRocket comparison cites about 168 kB min+gzip for v0.175 and about 1.4 MB for Babylon.js 8.1.1 — [LogRocket](https://blog.logrocket.com/three-js-vs-babylon-js/). A Utsubo article cites roughly 500 kB-1 MB for a tree-shaken Three.js core, which contradicts the 168 kB figure (different measurement basis) — [Utsubo](https://www.utsubo.com/blog/threejs-vs-unity-web-comparison).
- Utsubo claims Three.js r186 removed minified builds and deprecated the CommonJS build; the GitHub release excerpt I read did not mention this (unverified).

**react-three-fiber**
- A forum thread covers R3F with WebGPU, WebGL2 fallback and tree-shaking (existence of support, not details) — [three.js forum](https://discourse.threejs.org/t/r3f-webgpu-webgl2-fallback-tree-shaking/87188). No R3F bundle-size data found.

**Babylon.js**
- Babylon.js 8.0 (27 Mar 2025) moved core shaders to WGSL, making it "about 2x smaller when targeting WebGPU" per the release notes (read via search summary) — [Windows Developer Blog](https://blogs.windows.com/windowsdeveloper/2025/03/27/announcing-babylon-js-8-0/). A tree-shakable WebGPU-only "Babylon Lite" exists, still working toward feature parity — [Babylon forum](https://forum.babylonjs.com/t/introducing-babylon-lite/63648). A Babylon.js 9.x line exists per search results (e.g. 9.21.0; not verified).

**PlayCanvas**
- Runtime about 300 kB per one comparison blog (no measured source) and WebGPU described as beta in a January 2026 forum mention; both unverified. — [Utsubo comparison](https://www.utsubo.com/blog/threejs-vs-babylonjs-vs-playcanvas-comparison)

**Morph targets and skinning on mobile**
- Three.js moved to texture-based morph targets (supports more than the old 4-8 limit) from r133, requiring WebGL 2 float textures — [three.js forum](https://discourse.threejs.org/t/gltf-morph-animation-retention-limits/41762)
- Known issue: morph targets broken on some mobile GPUs under WebGL 2 (Mali-related reports) — [GitHub issue summary](https://lightrun.com/answers/mrdoob-three-js-morph-targets-broken-on-some-mobile-devices-using-webgl-2); Babylon.js report of broken morphs on Samsung S9 (Exynos 9810) — [Babylon forum](https://forum.babylonjs.com/t/morph-targets-on-samsung-s9-exynos-9810-is-broken/32701)
- Babylon profiling found most CPU time in updating per-target influences; advice: reduce target count, remove static targets, or use bones instead — [Babylon forum](https://forum.babylonjs.com/t/babylon-blendshapes-animation-player-fps-drops-and-glitch/41884). Three.js WebGPURenderer shader-compile time grows with many morphs — [three.js forum](https://discourse.threejs.org/t/webgpurenderer-shader-compilation-time-is-long-with-models-with-a-lot-of-morphs/60446)
- I found no published benchmark of skinning or morph throughput on named mid-range phones.

**glTF delivery**
- Meshopt vs Draco: a 2026-updated third-party guide recommends Meshopt for animated/morph-target models because Draco leaves morph targets and animation untouched, and notes Draco decodes more slowly and needs a bigger decoder — [Cinevva guide](https://app.cinevva.com/guides/optimize-glb-for-web). A Babylon forum user found Draco decode time can outweigh download savings on older mobiles — [Babylon forum](https://forum.babylonjs.com/t/how-to-fast-loading/25386). Unity's docs call GLB with Draco + KTX2 the best mobile/web combination (does not address morphs) — [Unity export guidelines](https://docs.unity.com/en-us/asset-transformer-sdk/2026.4/manual/sdktips/export-guidelines)
- meshoptimizer: vertex decode 3-6 GB/s, vertex data typically 2-4x smaller than already-quantised data, indices about 1-1.2 bytes per triangle; gltfpack available as native binary or npm — [meshoptimizer README](https://github.com/zeux/meshoptimizer). glTF-Transform CLI offers `meshopt` ("geometry and animation"), `draco`, `quantize`, and KTX ETC1S / UASTC commands — [glTF-Transform CLI](https://gltf-transform.dev/cli)
- KTX2 mainly reduces GPU memory and helps phones that stutter or crash — [Cinevva guide](https://app.cinevva.com/guides/optimize-glb-for-web). A forum thread discusses texture-based morph targets combined with meshopt-compressed meshes (a compatibility area to test) — [three.js forum](https://discourse.threejs.org/t/texture-based-morph-targets-with-meshopt-compressed-mesh/36799)

### Inferences
- Stay on Three.js with vanilla TypeScript for an embeddable widget: smallest footprint, existing code, WebGL2 path proven on mid-range phones. Use `WebGLRenderer` as default for a single body; WebGPU adds little for this workload and has an extra browser matrix (no Firefox Android, Linux in progress, unknown Samsung Internet status).
- R3F adds React as a dependency inside third-party merchant pages (Cafe24/Naver pages are not React apps) with no benefit for a widget; Babylon's bundle is several times larger; PlayCanvas is editor-centric; model-viewer (by memory, wraps Three.js, so it cannot be smaller; not verified in this research) offers little control over per-frame morph solving.
- Design to avoid the documented risks: keep active morph targets to a small set (roughly 10-30 shared across the body mesh rather than hundreds), keep the base mesh to about 10-15k triangles, and test on at least one Mali-GPU and one Adreno phone plus iOS Safari. An alternative that sidesteps morph-target limits is CPU-side vertex blending of the base mesh with Float32Array deltas or a custom vertex shader with a small number of packed attributes (my suggestion, untested).
- Ship with meshopt (+ quantisation) and KTX2 textures, with a no-decoder fallback.

### Gaps
- No mid-range-phone benchmark for Three.js skinning/morph performance; no per-device data for Korean-popular phones (Samsung Galaxy A series) or Samsung Internet WebGPU status.
- model-viewer, PlayCanvas and Babylon bundle sizes could not be measured (Bundlephobia returned HTTP 429); PlayCanvas and R3F figures are unsourced.
- WebGPURenderer maturity is disputed between sources; official manual page could not be fetched.
- Naver Smart Store / Cafe24 embed constraints (script injection allowed, CSP, iframe policy) not covered here.

---

## 4. Garments in 3D: how production virtual-fitting products show clothing, and the per-SKU cost

### Takeaway
The credible options are: (a) pre-simulated 3D garments authored in CLO/Browzwear/Style3D/Marvelous Designer and exported as GLB per graded size, (b) generative-AI 2D try-on (cheap per image, but not measurement-accurate), and (c) lightweight geometric approximations. Real-time physical cloth simulation in the browser has research demos but no verified shipping product. 3D garment authoring is a per-SKU cost of tens to a few hundred USD according to vendor-sourced figures, which is the main scaling constraint for merchants with thousands of products.

### Cited Findings

**Authoring tools and web export**
- Browzwear VStitcher exports glTF/GLB (Render > 3D Object > GLTF v2 > GLB) and has a Sketchfab integration for web embedding — [Sketchfab/Browzwear](https://sketchfab.com/blogs/enterprise/?p=6892); [Browzwear blog](https://browzwear.com/blog/browzwear-collaborates-with-sketchfab). Adobe's conversion guide advises against enabling inside geometry or garment thickness unless needed because they raise polycount — [Adobe guide](https://helpx.adobe.com/sunrise/meshes/convert-to-supported/browzwear.html). B2B platform NuORDER requires 3D files as GLB/glTF and documents CLO and Browzwear export steps — [NuORDER helpdesk](https://helpdesk.nuorder.com/hc/en-us/articles/4405475397019)
- CLO exports glTF, FBX and OBJ; native formats do not export (community post, not official docs) — [CLO support community](https://support.clo3d.com/hc/en-us/community/posts/24400472108441-File-Export); Sketchfab has a CLO export preset page — [Sketchfab help](https://help.sketchfab.com/en/articles/16152834-clo)
- Marvelous Designer 2026.0 added glTF support (CG Channel, April 2026; via search summary) — [CG Channel](https://www.cgchannel.com/tag/everywear/)
- Style3D claims its GLB export carries cloth-simulation data and that real-time review of high-fidelity animated GLB garments needs modern GPUs or cloud rendering (vendor claims, unverified) — [Style3D blog](https://www.style3d.com/blog/?p=17178)
- None of CLO, Browzwear, Style3D or Marvelous Designer authoring apps run fully in the browser in my sources; they are desktop authoring tools whose output is exported and viewed in browser viewers (Sketchfab or custom WebGL). (Absence of evidence, not proof.)

**Per-SKU cost and licence cost (vendor or vendor-adjacent sources; treat as directional)**
- Competitor-sourced licence figures: CLO3D about USD 50/month per user; Browzwear team plans can exceed USD 3,950/yr plus implementation costs "up to $500K+" — [Style3D CLO comparison](https://www.style3d.com/blog/?p=17643)
- Outsourced digital garment from about USD 39 per style, scaling with complexity and colourways; 24-48 hours per digital sample (a 3D studio blog; source attribution from search summary, likely binarycloth.com) — [Binarycloth](https://binarycloth.com/what-is-3d-fashion-design/)
- In-house modelling of an apparel item usually 4-8 hours, roughly USD 100-300 per SKU (3D-asset vendor) — [Tripo: scaling AR try-on pipelines across 1,000+ SKUs](https://www.tripo3d.ai/e-commerce/scale-ar-virtual-try-on-thousands-fashion-skus)
- Style3D marketing claims digital sampling cuts physical samples per style from 15-25 to 1-2 (vendor claim) — [Style3D](https://www.style3d.com/blog/?p=16595)

**Real-time cloth simulation**
- A 2025 WebGPU mass-spring study reports real-time collisions between cloth models of 4K to 100k nodes and a 100K-triangle surface in the browser; source code on GitHub — [arXiv 2507.11794](https://arxiv.org/pdf/2507.11794). Older GPU draping research (2012) dressed a body in 0.2 s on then-current GPUs — [Eurographics poster page](https://diglib.eg.org/handle/10.2312/pg20181288?show=full)
- Learned drape from parametric avatars and 2D garment panels at interactive rates — [arXiv 2009.04592 (2020)](https://arxiv.org/pdf/2009.04592); [example-based real-time clothing synthesis, arXiv 2101.03088](https://arxiv.org/pdf/2101.03088). The core obstacle: each body shape needs its own simulation or setup (search summary of the literature).
- Patent description of a commercial-style pipeline: graded virtual garments stored per size, nearest size to the avatar selected, draped using fabric constants, with fit analysis — patents describe claims, not deployments — [US 10628729](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/10628729)
- I found no result showing a shipping browser-based 3D-avatar try-on with real-time cloth physics.

**2D AI generation**
- Google Vertex AI Virtual Try-On models (virtual-try-on-001; a preview-08-04 variant) — [Google docs](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/imagen/virtual-try-on-001). A third-party aggregator lists USD 0.06 per image and deprecation on 2027-03-15 (not verified against Google's price page) — [Maxim/Bifrost listing](https://www.getmaxim.ai/bifrost/model-library/compare/vertex_ai/virtual-try-on-001)
- FASHN API: on-demand about USD 0.075 per credit; Try-On v1.6 costs 1 credit per output (stable since 25 Jun 2025); "tryon-max" (preview, released 26 Jan 2026) costs 1-5 credits per image depending on resolution (1k/2k/4k) and mode (fast/balanced/quality); failed predictions are free — [FASHN docs](https://docs.fashn.ai/llms-full.txt); [FASHN API pricing](https://help.fashn.ai/plans-and-pricing/api-pricing); other fal.ai listings: Kling Kolors about USD 0.07, Leffa about USD 0.10 per generation; one fal page lists FASHN v1.5 at USD 0.039 (conflicts) — [fal.ai guide](https://fal.ai/learn/tools/best-virtual-try-on-apis-2026)
- Research on size-variable diffusion try-on (2025) shows different garment sizes on one person without 3D simulation — [arXiv 2504.00562](https://arxiv.org/pdf/2504.00562)

**Korea-specific signals**
- Ably (Korean fashion platform) launched "AI virtual fitting" in April 2024 — [Asiae](https://www.asiae.co.kr/en/article/2024040508151947896); Perfect Corp offers a paste-a-script eyewear fitting room compatible with Cafe24 — [Perfect Corp](https://www.perfectcorp.com/ko/business/solutions/online-service/eye-wear); Korean players listing 3D fitting/size recommendation: Avumi, Style.me, Size Korea Metacommerce (14 body measurements from 3D scan) — [Avumi](https://creati.ai/ko/ai-tools/avumi/); [Style.me](https://pollo.ai/ko/im/styleme); [Size Korea Metacommerce](https://apps.apple.com/np/app/size-korea-metacommerce/id1661076998). Cafe24 app-market or Smart Store native 3D garment try-on solutions were not found.

### Inferences
- A pragmatic hybrid: pre-simulated, size-graded GLB garments only for a hero subset of SKUs (authored in CLO/Style3D/Browzwear), and a lower-cost "fit visualisation" for the long tail (body mesh coloured by ease or tension computed from garment flat measurements vs body girths, plus size recommendation), avoiding any per-SKU 3D authoring for most of the catalogue.
- Per-SKU arithmetic from the cited vendor figures: 1,000 SKUs at USD 39 to USD 300 each is roughly USD 39k-300k before colourway or per-body-size variants, and each avatar body shape or size multiplies simulation work for pre-simulated garments. This is why merchants with thousands of SKUs cannot be asked to supply bespoke 3D garments for every item; the cost makes 3D garment-on-parametric-body a premium tier.
- Real-time in-browser physics is a research-stage option; the shape-dependent simulation requirement (above) makes it risky for a small team. Learned/approximate drape (neural or offset-shell) is a later R&D item.
- Generative 2D try-on (USD 0.04-0.2 per image) is complementary, not a replacement: it cannot guarantee that the displayed fit reflects entered centimetre measurements.

### Gaps
- No independent, current per-SKU price from CLO, Browzwear or Style3D; the Style3D pricing table was truncated. Figures above are from competitors or sellers.
- No fashion-tech engineering blog describing a deployed pre-simulated-garment web pipeline at scale was found.
- Whether Style3D, CLO or Browzwear have browser-based editing products (not just viewers) in late 2026 was not checked beyond export/viewer paths.
- Garment licensing terms for exported GLB from CLO/Marvelous Designer (asset marketplaces vs own designs) not researched.
- The Korea Times May 2026 article on AI in Korean fashion retail surfaced in search but was not read — [Korea Times](https://www.koreatimes.co.kr/business/companies/20260522/ai-reshapes-koreas-fashion-retail-manufacturing-landscape).

---

## 5. Ready-made avatar / 3D fitting vendors and SDKs (build vs buy), with public pricing

### Takeaway
Public pricing is mostly visible for Shopify-app try-on vendors (USD 3-1,750/month) and for AI try-on APIs (USD 0.04-0.21 per image). Dedicated 3D-fitting SDKs for Cafe24/Naver have no public pricing and no evidenced Cafe24 integration in my sources. The 2026 collapse of avatar-SDK vendors (Ready Player Me, Union Avatars) and Meshcapade's absorption by Epic show vendor-continuity risk for "buy".

### Cited Findings
- Shopify-app price points (list prices at time of crawl, may be stale): Fytted from USD 3/month with 10 try-ons then USD 0.45 per extra; TryOnAI from USD 8.99/month plus usage; AlterEgo USD 49/month for up to 2 garments and 500 try-ons; CaaS USD 54/month for 100 generations; AI Frame USD 19.99/month for 100 try-ons; 3DLook YourFit USD 999/month (size-recommendation tier) plus a USD 1,000 onboarding fee, with photo-based body measurement from two smartphone photos; UTRY starter USD 1,550/month; OptiDress includes measurement-based size recommendation and retains the avatar for 30 days. — [Fytted](https://apps.shopify.com/fytted); [TryOnAI](https://apps.shopify.com/tryonaishopfy); [AlterEgo](https://apps.shopify.com/alterego-virtual-fitting); [CaaS](https://apps.shopify.com/caas-virtual-try-on); [AI Frame](https://apps.shopify.com/aiframe-virtual-tryon); [3DLook YourFit](https://apps.shopify.com/yourfit-by-3dlook); [UTRY](https://apps.shopify.com/utry-merch-store-app); [OptiDress](https://apps.shopify.com/optidress)
- Sizebay estimates body measurements from weight, height and age — [Capterra listing](https://www.capterra.com/p/218571/Sizebay/). Virtusize appears as a size-recommendation competitor in Korean-language results — [Virtusize](https://virtusize.com/ko/articles)
- Avatar/SDK platforms: Ready Player Me ended 31 Jan 2026 (see section 1). Avatar SDK (MetaPerson, Unity/Unreal/Web/iOS/Android SDKs), Genies and Avaturn are named as replacements, mostly in vendor-authored roundups (no prices retrieved) — [Avatar SDK RPM migration guide](https://avatarsdk.com/blog/2026/07/07/ready-player-me-migration-guide/); [Genies alternatives](https://genies.com/blog/ready-player-me-discontinued-alternatives)
- Body-model licence as a "buy" component: Meshcapade / Max Planck Innovation SMPL licence figures in section 1 (EUR 1,500-2,000/yr Micro; EUR 10,000-32,500/yr SME; unreconciled).
- AI try-on APIs: see section 4 (FASHN about USD 0.075/image; Google Vertex about USD 0.06/image per aggregator, unverified).
- Style3D, CLO and Browzwear are authoring-side vendors (section 4), not storefront SDKs.

### Inferences
- "Buy" for the body model means a licence (SMPL) or an avatar SDK; "buy" for garments means authoring services or an AI-image API. Only the body is plausibly built in-house at low cost given CC0/Apache sources.
- Vendor-continuity risk is concrete in 2026 (two avatar platforms and one body-model company changed hands or closed). Prefer open-licence assets you can fork and self-host, and keep the API contract independent of any third-party SDK.
- Shopify-app prices are not comparable to a Korean B2B API product but bound what merchants see: low-cost AI try-on at USD 0.05-0.5 per use versus measurement/size-recommendation tiers at USD 1,000+/month.

### Gaps
- No public pricing found for Zyler, Kivisense, Vue.ai, Perfitly, Bold Metrics, Fit Analytics, True Fit, Zeekit-derived services or MetaPerson; these were not individually researched.
- No Cafe24 or Naver Smart Store marketplace listing for a 3D garment try-on or avatar solution was verified; Korean-vendor evidence is thin (app-store and aggregator pages).

---

## 6. Pragmatic migration path from the ellipse mannequin (which model, pipeline, tools, effort)

### Takeaway
Replace the lofted-ellipse body with a CC0 MakeHuman/MPFB-derived base mesh exported from Blender as a meshopt-compressed GLB with a small set of morph targets, and drive those with a TypeScript girth solver so that chest, waist and hip match the entered centimetres on the rendered mesh. Treat MHR (Apache 2.0, statistical, 20 body-shape params) as the realism upgrade and SMPL as a paid last resort. All effort figures below are my estimates, not sourced.

### Cited Findings (the facts this plan rests on)
- CC0 core assets and GPL/AGPL tooling: [MakeHuman licence](https://static.makehumancommunity.org/about/license.html); MPFB Blender add-on: [Blender Extensions](https://extensions.blender.org/add-ons/mpfb/)
- MakeHuman-derived data is the foundation of Anny (CC0 `mpfb2` data, Apache 2.0 code): [github.com/naver/anny](https://github.com/naver/anny)
- MHR ships an FBX rig with identity blendshapes and a glTF exporter for poses: [github.com/facebookresearch/MHR](https://github.com/facebookresearch/MHR)
- Meshopt compresses geometry and animation, KTX2 for textures: [glTF-Transform CLI](https://gltf-transform.dev/cli); [Cinevva guide](https://app.cinevva.com/guides/optimize-glb-for-web)
- Regression error floor for statistical shape from circumferences (13-20 mm MAE): [SHAPY](https://ar5iv.arxiv.org/html/2206.07036)
- Three.js texture-based morph targets (WebGL2) and mobile GPU caveats: [three.js forum](https://discourse.threejs.org/t/gltf-morph-animation-retention-limits/41762); [GitHub issue summary](https://lightrun.com/answers/mrdoob-three-js-morph-targets-broken-on-some-mobile-devices-using-webgl-2)

### Inferences (proposed plan; estimates are mine)
1. **Foundation (about 1 week).** Write the measurement definitions as slicing planes on the mesh (chest, waist, hip, thigh, shoulder width, arm length, back length, leg length) and a test harness that computes mesh girths. Keep the ellipse mannequin as the fallback/loading placeholder and as the oracle of exact girth.
2. **Base asset (about 2-3 weeks).** In Blender with the MPFB add-on, generate a neutral base mesh (roughly 10-15k tris, one skeleton optional), author or select 10-30 targets covering the 8 measurements plus macro shape axes (weight, muscle, height, shoulder, torso length, leg length, bust/hip shape), export to GLB with gltfpack/glTF-Transform meshopt and KTX2 textures. Check the licence of each MPFB asset pack (CC0 core vs CC-BY packs).
3. **Runtime solver (about 2-3 weeks).** In TypeScript: precompute a girth/length Jacobian per morph target offline; at runtime solve a small bounded least-squares problem (with soft priors) for morph weights from the eight inputs, then verify actual mesh girths by slicing and run a 1-2 step correction. Target: rendered girths within a stated tolerance (for example 0.5 cm of the input). Evaluate against a grid of Korean-typical size ranges.
4. **Hardening (about 2 weeks).** Test on WebGL2 across iOS Safari, Samsung Internet/Chrome Android on Mali and Adreno phones; budget load size (aim for a few hundred KB GLB plus Three.js tree-shaken); add WebGL context-loss handling; keep `WebGLRenderer` default, with WebGPURenderer opt-in only if there is a measured need.
5. **Realism upgrade (optional, about 4-6 weeks).** Prototype MHR body-shape identity blendshapes (or Anny `mpfb2` topology only) as an alternative asset; fit a statistical prior (PCA coefficients) so unconstrained shape dimensions look natural; bake to glTF morph targets. Confirm licence files with counsel first.
6. **Garments (start after body is stable).** Begin with one or two hero garments exported from CLO/Browzwear/Style3D as GLB at 3-5 graded sizes, plus a "fit/ease heatmap" on the body for the long tail; defer real-time cloth simulation.
7. **Only if needed:** SMPL commercial licence (price unreconciled; patent), necessary only if you need SMPL-based ML compatibility (for example photo-to-body research stacks).

Overall rough effort for steps 1-4: about 7-9 engineer-weeks for one engineer with Blender and Three.js experience (my estimate).

### Gaps
- No sourced effort/time benchmarks from teams that built this migration; the estimates are mine.
- Whether MPFB's shipped macro/measure modifiers can be exported as clean glTF morph targets without losing their multiplicative macro-modifier behaviour was not verified.
- Legal review (SMPL patent exposure; MHR/ATLAS weight terms; CC-BY packs) not performed.
- Naver Smart Store embedding constraints and Cafe24 script-injection policy (which determine how heavy a widget can be and whether WebGPU or iframes are usable) were outside the sources gathered.
