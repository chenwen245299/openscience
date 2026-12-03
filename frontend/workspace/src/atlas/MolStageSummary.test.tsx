import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import type { JSX } from "solid-js"
import solid from "vite-plugin-solid"
import { createTestServer } from "../../test/vite"
import { parseArtifact, parseProgress, type Artifact, type Progress, type Provenance } from "./mol-pipeline"
import { findingPaper, findingValue } from "./mol-pipeline-reasons"

const server = await createTestServer({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  mode: "production",
  logLevel: "silent",
  plugins: [solid({ ssr: false, dev: false })],
  server: { middlewareMode: true },
  appType: "custom",
  resolve: { conditions: ["browser", "production"], dedupe: ["solid-js", "solid-js/web"] },
  ssr: { noExternal: true, resolve: { conditions: ["browser", "production"] } },
})
const [subject, web, view, state, core] = await Promise.all([
  server.ssrLoadModule("/src/atlas/MolStageSummary.tsx") as Promise<typeof import("./MolStageSummary")>,
  server.ssrLoadModule("solid-js/web") as Promise<typeof import("solid-js/web")>,
  server.ssrLoadModule("/src/atlas/MolPipelineView.tsx") as Promise<typeof import("./MolPipelineView")>,
  server.ssrLoadModule("/src/atlas/mol-pipeline-state.ts") as Promise<typeof import("./mol-pipeline-state")>,
  server.ssrLoadModule("solid-js") as Promise<typeof import("solid-js")>,
])
const cleanups: Array<() => void> = []
afterAll(() => server.close())
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  document.body.replaceChildren()
})

function mount(
  stage: string,
  artifact?: Artifact,
  trace: Provenance[] = [],
  goal?: Extract<Artifact, { artifact: "goal" }>,
) {
  const host = document.createElement("div")
  document.body.append(host)
  cleanups.push(web.render(() => subject.MolStageSummary({ stage, artifact, trace, goal }) as JSX.Element, host))
  return host
}

describe("molecular stage summaries", () => {
  test("aggregates repeated source calls while showing partial and complete failures", () => {
    const host = mount("step1", undefined, [
      { stage: "step1", action: "search", source: "openalex", hits: 7, query: "private query detail" },
      { stage: "step1", action: "search", source: "openalex", hits: 3 },
      { stage: "step1", action: "search_failed", source: "openalex", error: "verbose error" },
      { stage: "step1", action: "search_failed", source: "arxiv" },
    ])
    expect(host.querySelectorAll(".molpipe__sources > li")).toHaveLength(2)
    expect(host.textContent).toContain("OpenAlex10 hits · partly unavailable")
    expect(host.textContent).toContain("arXiv0 hits · unavailable")
    expect(host.textContent).not.toContain("private query detail")
    expect(host.textContent).not.toContain("verbose error")
  })

  test("reports a dropped source as given-up coverage, not as one more failed query", () => {
    const live = mount("step1", undefined, [
      { stage: "step1", action: "search", source: "openalex", hits: 4 },
      { stage: "step1", action: "search_failed", source: "arxiv" },
      { stage: "step1", action: "search_failed", source: "arxiv" },
      { stage: "step1", action: "source_dropped", source: "arxiv", failures: 2, queries_skipped: 1 },
    ])
    expect(live.textContent).toContain("arXiv0 hits · dropped after 2 failures")
    const arxiv = live.querySelector<HTMLDetailsElement>('[data-source="arxiv"]')!
    arxiv.open = true
    arxiv.dispatchEvent(new Event("toggle"))
    expect(arxiv.textContent).toContain("Dropped after 2 consecutive failures; 1 later query was not sent")

    const saved = mount("step1", {
      artifact: "evidence",
      found: 4,
      unique: 4,
      selected: 2,
      papers: [{ title: "Kept paper" }, { title: "Other kept paper" }],
      attempts: [
        { source: "openalex", query: "NIR-II", ok: true, hits: 4 },
        { source: "arxiv", query: "NIR-II", ok: false, error: "429" },
        { source: "arxiv", query: "AIE", ok: false, error: "429" },
        { source: "arxiv", ok: false, dropped_after: 2, queries_skipped: 2 },
      ],
    })
    expect(saved.textContent).toContain("arXiv0 hits · dropped after 2 failures")
    const record = saved.querySelector<HTMLDetailsElement>('[data-source="arxiv"]')!
    record.open = true
    record.dispatchEvent(new Event("toggle"))
    expect(record.textContent).toContain("2 later queries were not sent")
    expect(saved.textContent).toContain("OpenAlex4 hits")
    expect(saved.textContent).not.toContain("OpenAlex4 hits ·")
  })

  test("separates excluded results from all retained papers and reasons in expandable Output", () => {
    const host = mount(
      "step1",
      {
        artifact: "evidence",
        found: 12,
        unique: 5,
        selected: 4,
        attempts: [{ source: "openalex", ok: true, hits: 12 }],
        papers: Array.from({ length: 4 }, (_, index) => ({
          title: `Paper ${index + 1}`,
          doi: `10.1/${index}`,
          selection_reason: "Topic matches: NIR-II",
        })),
        excluded_papers: [{ title: "Lower ranked paper", selection_reason: "Below the top 4 in relevance ranking" }],
        findings: [{ quantity: "plqy", verified: false }],
      },
      [{ stage: "step1", action: "search", source: "openalex", hits: 12 }],
    )
    expect(host.querySelectorAll(".molpipe__sources > li")).toHaveLength(1)
    expect(host.textContent).toContain("5 unique papers · 4 kept · 1 not kept")
    expect(host.querySelector("a")?.href).toBe("https://doi.org/10.1/0")
    const output = host.querySelector<HTMLDetailsElement>('[data-output="evidence"]')!
    const excluded = host.querySelector<HTMLDetailsElement>(".molpipe__decisions")!
    expect(output.open).toBe(false)
    expect(excluded.open).toBe(false)
    expect(output.querySelectorAll('[data-decision="kept"]')).toHaveLength(4)
    expect(output.querySelectorAll('[data-decision="excluded"]')).toHaveLength(0)
    expect(excluded.querySelectorAll('.molpipe__item[data-decision="excluded"]')).toHaveLength(1)
    expect(output.querySelectorAll(".molpipe__item-detail")).toHaveLength(4)
    expect(output.querySelector(".molpipe__item-detail")?.textContent).toContain("Topic matches: NIR-II")
    expect(host.textContent).toContain("Lower ranked paper")
    expect(host.textContent).toContain("Below the top 4")
    expect(host.querySelector(".molpipe__handoff")?.textContent).toContain("4 papers · 0 design takeaways")
    expect(host.textContent).toContain("No body-reviewed design takeaways")
  })

  test("does not invent excluded paper reasons for older runs or render unsafe paper links", () => {
    const host = mount("step1", {
      artifact: "evidence",
      found: 8,
      unique: 6,
      selected: 1,
      papers: [{ title: "Legacy paper", url: "javascript:alert(1)" }],
    })
    expect(host.textContent).toContain("Excluded paper details were not saved")
    expect(host.textContent).toContain("Retention reason was not saved")
    expect(host.querySelector("a")).toBeNull()
    expect(host.textContent).not.toContain("Below the top")
  })

  test("makes failed-check fallback molecules visible alongside filtering and handoff", () => {
    const host = mount("step2", {
      artifact: "retrieved",
      retrieved: 12,
      unique: 8,
      passed_gate: 0,
      gate_used_fallback: true,
      attempts: [{ ok: true, molecules: 12 }],
      rejected_counts: { duplicate: 3, unparsable: 1, no_carbon: 0 },
      molecules: [
        {
          id: "CID1",
          smiles: "CCO",
          score: 0.12,
          gate: { pass: false, checks: [{ pass: false, detail: "No conjugated system" }] },
        },
      ],
    })
    expect(host.textContent).toContain("PubChem12 hits")
    expect(host.querySelector('img[alt="PubChem logo"]')).not.toBeNull()
    expect(host.querySelector('img[alt="RDKit logo"]')).not.toBeNull()
    expect(host.querySelector<HTMLDetailsElement>('[data-output="retrieved"]')?.open).toBe(false)
    expect(host.textContent).toContain("3 duplicates · 1 invalid structures")
    expect(host.textContent).toContain("8 fail structural checks")
    expect(host.textContent).toContain("Shortlist includes candidates that failed checks")
    expect(host.textContent).toContain("No conjugated system")
    expect(host.querySelector(".molpipe__handoff")?.textContent).toContain(
      "1 shortlisted molecules for parent selection",
    )
  })

  test("shows the generation engine, selected structures and recorded next validation", () => {
    const host = mount("step3", {
      artifact: "designed",
      generated: 50,
      passed_gate: 35,
      engine: "rdkit",
      moves: ["extend_conjugation"],
      engine_notes: ["REINVENT unavailable; used RDKit."],
      molecules: [
        {
          architecture: "TPA–BBTD–TPA",
          smiles: "c1ccccc1",
          score: 0.8,
          gate: { pass: true },
          synthesizability: { sa_score: 3.2 },
        },
      ],
      next_round: ["Verify the top candidates with TD-DFT", "Check retrosynthesis"],
    })
    expect(host.textContent).toContain("RDKit · extend conjugation")
    expect(host.querySelector('img[alt="RDKit logo"]')).not.toBeNull()
    expect(host.querySelector<HTMLDetailsElement>('[data-output="designed"]')?.open).toBe(false)
    expect(host.textContent).toContain("50 generated · 35 pass checks · 1 shortlisted")
    expect(host.textContent).toContain("TPA–BBTD–TPA")
    expect(host.textContent).toContain("score 0.800 · SA 3.2")
    expect(host.querySelectorAll(".molpipe__next li")).toHaveLength(2)
    expect(host.textContent).not.toContain("c1ccccc1")
  })

  test("ignores an incomplete or unrelated artifact", () => {
    expect(parseArtifact('{"artifact":"evidence"')).toBeUndefined()
    expect(parseArtifact('{"artifact":"evidence","papers":null}')).toBeUndefined()
    expect(parseArtifact('{"artifact":"other","papers":[]}')).toBeUndefined()
  })

  test("shows every retained paper's recorded reason and expandable selection evidence", () => {
    const host = mount("step1", {
      artifact: "evidence",
      found: 12,
      unique: 10,
      selected: 1,
      papers: [
        {
          title: "NIR-II Type I luminogen",
          year: 2025,
          selection_reason: "Title matches: NIR-II, Type I; ranked #1 of 10",
          selection_details: [
            "Relevance score 1.5000: topic coverage +1.0000",
            "Abstract evidence for hypoxia: works in hypoxia",
          ],
        },
      ],
    })
    const output = host.querySelector<HTMLDetailsElement>('[data-output="evidence"]')!
    output.open = true
    expect(output.querySelector(".molpipe__reason")?.textContent).toContain(
      "Why kept: Matches 2 requested topics in the title",
    )
    expect(output.querySelector(".molpipe__topics")?.textContent).toContain("NIR-II")
    const evidence = output.querySelector<HTMLDetailsElement>(".molpipe__reason-details")!
    expect(evidence.open).toBe(false)
    evidence.open = true
    expect(evidence.querySelectorAll("li")).toHaveLength(3)
    expect(evidence.textContent).toContain("Recorded reason: Title matches: NIR-II, Type I; ranked #1 of 10")
    expect(evidence.textContent).toContain("Abstract evidence for hypoxia")
  })

  test("uses saved goal and abstract matches to inspect older papers without inventing a ranking rationale", () => {
    const host = mount(
      "step1",
      {
        artifact: "evidence",
        found: 12,
        unique: 10,
        selected: 1,
        papers: [{ title: "AIE luminogen", abstract: "NIR-II emission under hypoxia.", relevance: 0.8 }],
      },
      [],
      { artifact: "goal", keywords: { concepts: ["AIE", "NIR-II", "hypoxia", "PDT"] } },
    )
    expect(host.textContent).toContain("Retention reason was not saved")
    expect(host.textContent).toContain("Detailed selection record was not saved")
    expect(host.textContent).toContain("Saved title matches: AIE")
    expect(host.textContent).toContain("Saved abstract matches: NIR-II, hypoxia")
    expect(host.textContent).toContain("Recorded relevance score: 0.8000")
    expect(host.textContent).not.toContain("#1")
    expect(host.textContent).not.toContain("matches: PDT")
  })

  test("distinguishes paper cards, summarizes topic matches and preserves the complete recorded reason", () => {
    const reason =
      "Title matches: phototheranostics; Abstract matches: AIE, PDT, PTT, hypoxia; Ranked #1 of 105; top 20 requested"
    const host = mount("step1", {
      artifact: "evidence",
      found: 120,
      unique: 105,
      selected: 2,
      papers: [
        {
          title: "NIR-II AIEgens for Phototheranostics",
          year: 2026,
          source: "openalex",
          found_by: ["openalex", "europepmc"],
          selection_reason: reason,
        },
        { title: "Type I Photosensitizers", year: 2022, selection_reason: "Topic matches: PDT" },
      ],
    })
    const cards = host.querySelectorAll(".molpipe__paper")
    expect(cards).toHaveLength(2)
    expect(cards[0].querySelector(".molpipe__paper-number")?.textContent).toBe("01")
    expect(cards[1].querySelector(".molpipe__paper-number")?.textContent).toBe("02")
    expect(cards[0].querySelector(".molpipe__paper-meta")?.textContent).toContain("2026OpenAlex · Europe PMC")
    expect(cards[0].querySelector(".molpipe__reason")?.textContent).toContain(
      "Matches 5 requested topics in the title and abstract",
    )
    expect(cards[0].querySelectorAll(".molpipe__topics > span")).toHaveLength(4)
    expect(cards[0].querySelector(".molpipe__topics-more")?.textContent).toBe("+2 in details")
    expect(cards[0].querySelector(".molpipe__reason-details")?.textContent).toContain(reason)
    expect(cards[1].textContent).not.toContain("hypoxia")
  })

  test("keeps legacy numerical evidence with its paper instead of presenting it as design guidance", () => {
    const host = mount("step1", {
      artifact: "evidence",
      found: 5,
      unique: 5,
      selected: 2,
      papers: [
        { title: "Yield paper", doi: "10.1/yield", url: "https://example.org/yield" },
        { title: "Preprint", arxiv_id: "1234.5678", url: "https://arxiv.org/abs/1234.5678" },
      ],
      findings: [
        {
          quantity: "plqy",
          label: "Quantum yield",
          value: "14.8",
          context: "The nanoparticle quantum yield is 14.8%.",
          source: "10.1/yield",
          verified: false,
        },
        { quantity: "lifetime_ns", value: 0, context: "A saved zero", source: "1234.5678", verified: true },
      ],
    })
    const output = host.querySelector<HTMLDetailsElement>('[data-output="evidence"]')!
    output.open = true
    const papers = output.querySelector<HTMLElement>('[data-section="papers"]')!
    const findings = output.querySelector<HTMLElement>('[data-section="findings"]')!
    const controls = [...output.querySelectorAll<HTMLButtonElement>(".molpipe__evidence-nav button")]
    expect(papers.hidden).toBe(false)
    expect(findings.hidden).toBe(true)
    controls[1].click()
    expect(papers.hidden).toBe(true)
    expect(findings.hidden).toBe(false)
    expect(controls[1].getAttribute("aria-pressed")).toBe("true")
    expect(findings.querySelectorAll(".molpipe__finding")).toHaveLength(0)
    expect(findings.textContent).toContain("No body-reviewed design takeaways")
    expect(controls).toHaveLength(2)
    const rows = papers.querySelectorAll(".molpipe__finding")
    expect(rows).toHaveLength(2)
    expect(rows[0].querySelector(".molpipe__finding-value")?.textContent).toBe("14.8%")
    expect(rows[0].querySelector("blockquote")?.textContent).toContain("nanoparticle quantum yield")
    expect(rows[0].querySelector("a")?.href).toBe("https://example.org/yield")
    expect(rows[0].querySelector("a")?.textContent).toBe("Yield paper")
    expect(rows[0].textContent).toContain("Needs verification")
    expect(rows[1].querySelector(".molpipe__finding-value")?.textContent).toBe("0 ns")
    expect(rows[1].textContent).toContain("Verified in run")
    expect(output.textContent).toContain("Papers and findings were not used automatically in this older run")
    controls[0].click()
    expect(papers.hidden).toBe(false)
    expect(findings.hidden).toBe(true)
    expect(papers.querySelectorAll(".molpipe__paper")).toHaveLength(2)
    const evidence = papers.querySelector<HTMLDetailsElement>("[data-paper-evidence]")!
    expect(evidence.open).toBe(false)
    evidence.open = true
    expect(evidence.textContent).toContain("14.8%")
  })

  test("does not invent absent finding values, units or ambiguous source papers", () => {
    expect(findingValue({ quantity: "plqy", verified: false })).toBe("Value not saved")
    expect(findingValue({ quantity: "plqy_frac", value: "0.14", verified: false })).toBe("0.14")
    expect(findingValue({ quantity: "extinction", value: "4 x 10^5", verified: false })).toBe("4 x 10^5")
    expect(
      findingPaper({ quantity: "plqy", source: "Same title", verified: false }, [
        { title: "Same title" },
        { title: "Same title" },
      ]),
    ).toBeUndefined()
    const host = mount("step1", {
      artifact: "evidence",
      found: 1,
      unique: 1,
      selected: 1,
      papers: [{ title: "Unsafe paper", doi: "10.1/unsafe", url: "javascript:alert(1)" }],
      findings: [{ quantity: "plqy", source: "10.1/unsafe", verified: false }],
    })
    const source = host.querySelector<HTMLAnchorElement>(".molpipe__finding-source a")!
    expect(source.href).toBe("https://doi.org/10.1/unsafe")
    expect(host.querySelector(".molpipe__finding-value")?.textContent).toBe("Value not saved")
    expect(host.querySelector('.molpipe__finding-badge[data-verified="false"]')).not.toBeNull()
  })

  test("shows the actual Step 2 inputs without implying that literature findings were applied", () => {
    const host = mount("step2", {
      artifact: "retrieved",
      molecules: [],
      routes: { structure_first: ["CCO", "CCN"] },
    })
    expect(host.querySelector(".molpipe__inputs")?.textContent).toContain("Design goal · 2 seed structures")
    expect(host.textContent).toContain("literature findings are not applied automatically")
  })

  test("shows design takeaways with rationale, next actions and supporting paper/body links, with numbers in paper evidence", () => {
    const host = mount("step1", {
      artifact: "evidence",
      found: 1,
      unique: 1,
      selected: 1,
      papers: [
        {
          title: "Structure study",
          doi: "10.1/body",
          year: 2025,
          full_text: { status: "retrieved", reviewed: true, url: "https://example.org/body" },
        },
      ],
      review: { status: "complete", papers_read: ["10.1/body"], gaps: ["Solvent dependence needs checking"] },
      findings: [
        {
          id: "F01",
          kind: "design_rule",
          quantity: "design_guidance",
          verified: true,
          review_status: "agent_reviewed",
          source: "10.1/body",
          section: "Results, page 4",
          statement: "Prioritize the supported donor/acceptor family for comparison.",
          category: "principle",
          rationale: "The body compares the donor/acceptor family with the control.",
          direction: "prefer",
          scope: "molecular",
          motifs: ["triphenylamine"],
          conditions: "Structural preference; aggregate measurements do not transfer to isolated molecules.",
          next_step_use: "Search this donor substructure and prioritize matching candidates.",
          context: "Actual saved body evidence.",
        },
      ],
      observations: [
        { quantity: "plqy", value: "5.8", verified: false, source: "10.1/body", context: "An abstract number lead." },
      ],
    })
    const findings = host.querySelector<HTMLElement>('[data-section="findings"]')!
    const buttons = host.querySelectorAll<HTMLButtonElement>(".molpipe__evidence-nav button")
    expect(buttons).toHaveLength(2)
    expect(host.querySelector('[data-section="observations"]')).toBeNull()
    expect([...buttons].some((button) => button.textContent?.includes("Values"))).toBe(false)
    buttons[1].click()
    expect(findings.hidden).toBe(false)
    expect(findings.textContent).toContain("Body reviewed")
    expect(findings.textContent).toContain("Design principle")
    expect(findings.textContent).toContain("Why: The body compares")
    expect(findings.textContent).toContain("For the next step: Search this donor substructure")
    expect(findings.textContent).toContain("aggregate measurements do not transfer")
    expect(findings.textContent).toContain("Results, page 4")
    expect(findings.textContent).not.toContain("5.8%")
    expect(findings.querySelector<HTMLAnchorElement>(".molpipe__finding-source a")?.href).toBe(
      "https://doi.org/10.1/body",
    )
    expect(findings.textContent).toContain("Supporting paper: Structure study")
    expect(findings.querySelector<HTMLAnchorElement>(".molpipe__item-detail a")?.href).toBe("https://example.org/body")
    expect(findings.textContent).toContain("2025 · 10.1/body")
    buttons[0].click()
    const evidence = host.querySelector<HTMLDetailsElement>(".molpipe__paper [data-paper-evidence]")!
    expect(evidence.open).toBe(false)
    evidence.open = true
    expect(evidence.textContent).toContain("5.8%")
    expect(host.textContent).toContain("Body reviewed by the agent")
  })

  test("does not count unreviewed body excerpts as findings while the agent is still summarizing", () => {
    const host = mount("step1", {
      artifact: "evidence",
      found: 1,
      unique: 1,
      selected: 1,
      papers: [{ title: "Body pending review" }],
      review: { status: "pending" },
      findings: [
        {
          kind: "design_rule",
          quantity: "structure_property",
          verified: false,
          review_status: "needs_review",
          statement: "Review this passage for a preference.",
          context: "An automatically selected excerpt.",
        },
      ],
    })
    expect(host.textContent).toContain("1 papers · 0 design takeaways")
    expect(host.querySelector('[data-section="findings"]')?.textContent).toContain(
      "Reading paper bodies and summarizing",
    )
    expect(host.textContent).not.toContain("Review this passage")
  })

  test("retains verifiable supporting citations for precaution/technique guidance in both downstream steps", () => {
    for (const artifact of ["retrieved", "designed"] as const) {
      const host = mount(artifact === "retrieved" ? "step2" : "step3", {
        artifact,
        molecules: [],
        literature_input: {
          finding_ids: [],
          guidance: [
            {
              id: "F02",
              kind: "design_rule",
              quantity: "design_guidance",
              review_status: "agent_reviewed",
              verified: true,
              category: "precaution",
              direction: "consider",
              source: "10.1/conditions",
              statement: "Keep the state-specific comparison conditions when planning the next experiment.",
              rationale: "The paper reports a formulation-specific effect.",
              conditions: "Matched aggregation conditions.",
              next_step_use: "Compare proposed modifications under matched conditions.",
              section: "Results · page 5",
              context: "A supporting passage saved from the body.",
              paper: {
                title: "Condition study",
                doi: "10.1/conditions",
                url: "https://example.org/paper",
                full_text: { status: "retrieved", url: "https://example.org/fulltext" },
              },
            },
          ],
        },
      })
      const guidance = host.querySelector<HTMLDetailsElement>("[data-design-guidance]")!
      guidance.open = true
      expect(guidance.textContent).toContain("Precaution")
      expect(guidance.textContent).toContain("For the next step: Compare proposed modifications")
      expect(guidance.querySelector<HTMLAnchorElement>(".molpipe__finding-source a")?.href).toBe(
        "https://example.org/paper",
      )
      expect(guidance.querySelector("blockquote")?.textContent).toContain("supporting passage")
      expect(guidance.querySelector<HTMLAnchorElement>(".molpipe__item-detail a")?.href).toBe(
        "https://example.org/fulltext",
      )
    }
  })

  test("shows the actual reviewed finding IDs and derived substructure queries used by database retrieval", () => {
    const host = mount("step2", {
      artifact: "retrieved",
      molecules: [],
      literature_input: {
        review_status: "complete",
        papers_read: ["10.1/body", "10.1/other"],
        finding_ids: ["F01"],
        queries: [{ scaffold: "triphenylamine", finding_id: "F01", source: "10.1/body" }],
        policy: "Soft preference; hard checks remain mandatory.",
      },
    })
    expect(host.textContent).toContain("2 paper bodies reviewed · 1 structural preferences used")
    expect(host.textContent).toContain("F01 → triphenylamine substructure search")
    expect(host.textContent).not.toContain("literature findings are not applied automatically")
  })

  test("shows each Step 2 molecule's retrieval, diversity and exact passed and unmet checks", () => {
    const host = mount("step2", {
      artifact: "retrieved",
      retrieved: 20,
      unique: 12,
      passed_gate: 6,
      molecules: Array.from({ length: 4 }, (_, index) => ({
        id: `CID${index}`,
        smiles: "CCO",
        score: 0.55,
        selection_reason: `Passed hard checks; score rank #${index + 1} of 6; retained after diversity filtering`,
        selection_details: ["Maximum Tanimoto similarity to earlier selections 0.420 <= 0.600"],
        retrieved_by: "criteria-first:anthraquinone",
        ranking: { ml_used: false },
        gate: {
          pass: true,
          checks: [
            { pass: true, severity: "hard", detail: "largest sp2 network is 38 atoms (need >= 24)" },
            {
              pass: false,
              severity: "soft",
              detail: "structural proxy puts this in NIR-I; target is NIR-II or redder",
            },
          ],
        },
      })),
    })
    const output = host.querySelector<HTMLDetailsElement>('[data-output="retrieved"]')!
    const more = output.querySelector<HTMLDetailsElement>(".molpipe__more")!
    output.open = true
    more.open = true
    expect(output.querySelectorAll(".molpipe__reason")).toHaveLength(4)
    expect(output.querySelectorAll('[data-decision="excluded"]')).toHaveLength(0)
    expect(output.textContent).toContain("Why shortlisted: Passed hard checks; score rank #4")
    const evidence = output.querySelector<HTMLDetailsElement>(".molpipe__reason-details")!
    evidence.open = true
    expect(evidence.textContent).toContain("Retrieved by: criteria-first:anthraquinone")
    expect(evidence.textContent).toContain("Tanimoto similarity")
    expect(evidence.textContent).toContain("Passed: largest sp2 network is 38")
    expect(evidence.textContent).toContain("Unmet preference: structural proxy puts this in NIR-I")
    expect(output.textContent).toContain("1 unmet preferences")
    expect(evidence.textContent).toContain("no trained model used")
  })

  test("shows Step 3 edit intent, parent score changes, model ranking and SA fallback honestly", () => {
    const host = mount("step3", {
      artifact: "designed",
      generated: 4,
      passed_gate: 4,
      engine: "rdkit",
      molecules: [
        {
          edit: "extend_conjugation",
          smiles: "CCO",
          score: 0.61,
          parent: "CID7",
          delta_vs_parent: -0.02,
          rationale: "Extend the conjugated path to target a red shift",
          selection_reason: "Fallback: no hard-check-passing design met the SA limit; retained despite high SA",
          selection_details: ["Synthetic accessibility estimate 8.00; requested maximum 6.00"],
          ranking: {
            ml_used: true,
            proxy_score: 0.55,
            ml_band_fit: 0.75,
            in_domain: false,
            components: { spectral_band: 0.3, unmet_preferences: -0.1 },
          },
          gate: { pass: true, checks: [{ pass: true, severity: "hard", detail: "largest sp2 network is 40 atoms" }] },
          synthesizability: { available: true, sa_score: 8 },
        },
      ],
    })
    const output = host.querySelector<HTMLDetailsElement>('[data-output="designed"]')!
    output.open = true
    const evidence = output.querySelector<HTMLDetailsElement>(".molpipe__reason-details")!
    evidence.open = true
    expect(output.textContent).toContain("Why shortlisted: Fallback")
    expect(evidence.textContent).toContain("requested maximum 6.00")
    expect(evidence.textContent).toContain("Design intent: Extend the conjugated path")
    expect(evidence.textContent).toContain("Modified parent: CID7")
    expect(evidence.textContent).toContain("score change from parent: -0.0200 (estimate)")
    expect(evidence.textContent).toContain("Combined ranking score 0.610: structural proxy 0.550; model band fit 0.750")
    expect(evidence.textContent).toContain("outside its training domain")
    expect(evidence.textContent).toContain("spectral band fit +0.3000; unmet preferences -0.1000")
    expect(host.querySelector('img[alt="RDKit logo"]')).not.toBeNull()
    expect(output.querySelector('[data-decision="kept"]')).not.toBeNull()
  })

  test("does not infer legacy diversity or SA thresholds or treat an unavailable SA score as zero", () => {
    const host = mount("step3", {
      artifact: "designed",
      engine: "rdkit",
      molecules: [
        {
          id: "Legacy design",
          smiles: "CCO",
          synthesizability: { available: false, sa_score: 0 },
        },
      ],
    })
    expect(host.textContent).toContain("Selection reason was not saved")
    expect(host.textContent).toContain("Synthetic accessibility score unavailable")
    expect(host.textContent).not.toContain("SA 0.0")
    expect(host.textContent).not.toContain("0.600")
    expect(host.textContent).not.toContain("6.00")
  })

  test("shows the actual generation tool logo before the final artifact is written", () => {
    const host = mount("step3", undefined, [
      { stage: "step3", action: "generate", engine: "rdkit", candidates: 12, kept: 3 },
    ])
    expect(host.querySelector('img[alt="RDKit logo"]')).not.toBeNull()
    expect(host.textContent).toContain("12 generated · 3 shortlisted")
  })

  test("expands all source hits by query with source logos and safe links", () => {
    const host = mount("step1", undefined, [
      {
        stage: "step1",
        action: "search",
        source: "openalex",
        query: "NIR-II",
        hits: 2,
        records: [
          { title: "First paper", doi: "10.1/first", year: 2025 },
          { title: "Unsafe URL", url: "javascript:alert(1)" },
        ],
      },
      {
        stage: "step1",
        action: "search",
        source: "openalex",
        query: "AIE",
        hits: 1,
        records: [{ title: "Third paper", url: "https://example.org/third" }],
      },
      { stage: "step1", action: "search", source: "arxiv", hits: 0 },
      { stage: "step1", action: "search", source: "europepmc", hits: 0 },
    ])
    expect(host.querySelectorAll(".molpipe__source-logo")).toHaveLength(3)
    const details = host.querySelector<HTMLDetailsElement>('[data-source="openalex"]')!
    expect(details.open).toBe(false)
    expect(host.querySelector(".molpipe__hits")).toBeNull()
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    expect(details.querySelectorAll(".molpipe__items > li")).toHaveLength(3)
    expect(details.textContent).toContain("NIR-II · 2 hits")
    expect(details.textContent).toContain("AIE · 1 hits")
    expect(details.querySelector("a")?.href).toBe("https://doi.org/10.1/first")
    expect(details.querySelectorAll("a")).toHaveLength(2)
    expect(details.textContent).toContain("2025")
  })

  test("explains missing hit details in older runs", () => {
    const host = mount("step2", undefined, [{ stage: "step2", action: "retrieve", hits: 30 }])
    const details = host.querySelector<HTMLDetailsElement>("details")!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    expect(details.textContent).toContain("individual results are unavailable")
    expect(details.querySelectorAll(".molpipe__items > li")).toHaveLength(0)
    expect(details.querySelector("img")?.alt).toBe("PubChem logo")
  })

  test("polling preserves collapsed stages, completed summaries, nested expansion and scroll position", () => {
    const pipeline = state.createPipelineState()
    const run: Progress = {
      question: "Design a molecule",
      mode: "full",
      output_dir: "/run",
      outcome: "running",
      updated: "1",
      stages: [
        { key: "goal", title: "Goal", status: "ok", seconds: 1, started: "first-run", produces: "goal_spec.json" },
        {
          key: "step1",
          title: "Literature",
          status: "running",
          seconds: 0,
          started: "2",
          produces: "evidence_pack.json",
        },
        {
          key: "step2",
          title: "Database retrieval",
          status: "pending",
          seconds: 0,
          started: null,
          produces: "molecule_set_retrieved.json",
        },
        {
          key: "step3",
          title: "Generation",
          status: "pending",
          seconds: 0,
          started: null,
          produces: "molecule_set_designed.json",
        },
      ],
    }
    const trace: Provenance[] = [
      {
        stage: "step1",
        action: "search",
        source: "openalex",
        hits: 1,
        query: "NIR-II",
        records: [{ title: "First paper" }],
      },
    ]
    pipeline.update({
      run: structuredClone(run),
      trace,
      artifacts: { goal: { artifact: "goal", modalities: ["PDT"] } },
    })
    const host = document.createElement("div")
    document.body.append(host)
    cleanups.push(
      web.render(
        () =>
          core.Show({
            get when() {
              return pipeline.state.run
            },
            children: (run) =>
              view.MolPipelineView({
                get run() {
                  return run()
                },
                get trace() {
                  return pipeline.state.trace
                },
                get artifacts() {
                  return pipeline.state.artifacts
                },
              }) as JSX.Element,
          }),
        host,
      ),
    )
    const stage = host.querySelectorAll(".molpipe__stage")[1]
    expect(host.querySelectorAll('[data-icon="check"]')).toHaveLength(1)
    expect(stage.querySelector('[data-icon="check"]')).toBeNull()
    const goal = host.querySelector(".molpipe__summary")
    const details = host.querySelector<HTMLDetailsElement>(".molpipe__source")!
    details.open = true
    details.dispatchEvent(new Event("toggle"))
    const hits = details.querySelector<HTMLElement>(".molpipe__hits")!
    hits.scrollTop = 30
    const stages = [...host.querySelectorAll<HTMLDetailsElement>(".molpipe__stage-disclosure")]
    expect(stages).toHaveLength(4)
    for (const disclosure of stages) {
      expect(disclosure.open).toBe(true)
      disclosure.open = false
    }
    for (let index = 0; index < 3; index++) {
      pipeline.update({ run: structuredClone(run), trace: structuredClone(trace), artifacts: {} })
      expect(host.querySelectorAll(".molpipe__stage")[1]).toBe(stage)
      expect(host.querySelector(".molpipe__summary")).toBe(goal)
      expect(goal?.textContent).toContain("PDT")
      expect(host.querySelector(".molpipe__source")).toBe(details)
      expect(details.open).toBe(true)
      expect(details.querySelector(".molpipe__hits")).toBe(hits)
      expect(hits.scrollTop).toBe(30)
      expect([...host.querySelectorAll(".molpipe__stage-disclosure")]).toEqual(stages)
      expect(stages.every((disclosure) => !disclosure.open)).toBe(true)
    }
    stages[1].open = true
    const next = structuredClone(run)
    next.stages[1].status = "ok"
    pipeline.update({
      run: next,
      trace: [
        ...trace,
        { stage: "step1", action: "search", source: "openalex", hits: 1, records: [{ title: "Second paper" }] },
      ],
      artifacts: {
        step1: {
          artifact: "evidence",
          found: 2,
          unique: 2,
          selected: 1,
          papers: [{ title: "First paper" }],
          attempts: [
            { source: "openalex", ok: true, hits: 2, records: [{ title: "First paper" }, { title: "Second paper" }] },
          ],
        },
      },
    })
    expect(stage.getAttribute("data-status")).toBe("ok")
    expect(host.querySelectorAll('[data-icon="check"]')).toHaveLength(2)
    expect(stage.querySelector('[data-icon="check"]')).not.toBeNull()
    expect(host.querySelector(".molpipe__source")).toBe(details)
    expect(details.open).toBe(true)
    expect(details.querySelector("summary")?.textContent).toContain("2 hits")
    expect(details.querySelectorAll(".molpipe__items > li")).toHaveLength(2)
    const output = host.querySelector<HTMLDetailsElement>('[data-output="evidence"]')!
    output.open = true
    const reason = output.querySelector<HTMLDetailsElement>(".molpipe__reason-details")!
    reason.open = true
    const findings = output.querySelector<HTMLElement>('[data-section="findings"]')!
    output.querySelectorAll<HTMLButtonElement>(".molpipe__evidence-nav button")[1].click()
    pipeline.update({ run: structuredClone(next), artifacts: {} })
    expect(host.querySelector('[data-output="evidence"]')).toBe(output)
    expect(output.open).toBe(true)
    expect(output.querySelector(".molpipe__reason-details")).toBe(reason)
    expect(reason.open).toBe(true)
    expect(output.querySelector('[data-section="findings"]')).toBe(findings)
    expect(findings.hidden).toBe(false)
    expect(output.querySelectorAll(".molpipe__evidence-nav button")[1].getAttribute("aria-pressed")).toBe("true")
    expect(output.textContent).toContain("First paper")
    const restart = structuredClone(next)
    restart.stages[0].started = "second-run"
    pipeline.update({ run: restart, trace: [], artifacts: {} })
    expect(host.textContent).not.toContain("PDT")
    expect(host.textContent).not.toContain("First paper")
    pipeline.clear()
    expect(pipeline.state.run).toBeUndefined()
    expect(pipeline.state.trace).toHaveLength(0)
    expect(Object.keys(pipeline.state.artifacts)).toHaveLength(0)
  })
})

describe("molecular design loop summaries", () => {
  const candidate = (id: string, fits: boolean) => ({
    id,
    smiles: "c1ccccc1",
    origin: "designed" as const,
    architecture: `${id} design`,
    score: fits ? 0.62 : 0.1,
    fits_profile: fits,
    failed_checks: fits ? [] : ["conjugated_system"],
    pareto_front: fits ? 1 : 2,
    uncertainty: { value: 0.77, basis: "structural novelty" },
    selection_reason: fits ? "Fits the full profile; rank #1" : "Does not fit the profile: sp2 network too small",
    selection_details: ["Objectives: fit 0.700 x weight 0.5"],
    checks: [{ rule: "conjugated_system", pass: fits, detail: "largest sp2 network", severity: "hard" }],
  })

  test("shows the ScoreCard pool, profile fit, uncertainty basis and why each candidate ranks where it does", () => {
    const host = mount("step4", {
      artifact: "scores",
      round: 1,
      pool: { retrieved: 1, designed: 2, unique: 3 },
      fits_profile: 2,
      uncertainty_basis: "structural novelty",
      models: { admet: "computed descriptors only; no ADMET model is bundled", surrogate: {} },
      candidates: [candidate("CID1", true), candidate("DES-A", true), candidate("DES-B", false)],
    })
    expect(host.textContent).toContain("3 candidates scored (1 retrieved, 2 designed) · 2 fit the full profile")
    expect(host.textContent).toContain("no lab measurements yet; uncertainty is structural novelty")
    expect(host.textContent).toContain("ADMET: computed descriptors only; no ADMET model is bundled")
    expect(host.textContent).not.toContain("Lab surrogate")
    expect(host.querySelector<HTMLDetailsElement>('[data-output="scores"]')?.open).toBe(false)
    expect(host.textContent).toContain("Does not fit · conjugated system · score 0.100")
    expect(host.textContent).toContain("Fits the full profile · score 0.620 · uncertainty 0.77 · Pareto front 1")
    expect(host.textContent).toContain("Compound ID: CID1")
    expect(host.textContent).not.toContain("c1ccccc1")
  })

  test("shows lab surrogate fits and predictions only when measurements trained them", () => {
    const host = mount("step4", {
      artifact: "scores",
      round: 2,
      pool: { retrieved: 0, designed: 1, unique: 1 },
      fits_profile: 1,
      uncertainty_basis: "lab surrogate",
      measured_compounds: 4,
      models: {
        surrogate: {
          plqy: { status: "fitted", n: 4, rmse: 0.0466, spearman: -0.2 },
          emission_max: { status: "not fitted: needs 3 measured compounds", n: 2 },
        },
      },
      candidates: [
        {
          ...candidate("DES-A", true),
          measured: { plqy: 0.1196 },
          predictions: { lab: { plqy: { utility: 0.0985, std: 0.0186, scale: "fraction" } } },
        },
      ],
    })
    expect(host.textContent).toContain(
      "Round 2: predictions and uncertainty from a surrogate trained on 4 measured compounds",
    )
    expect(host.textContent).toContain("plqy: 4 compounds · leave-one-out RMSE 0.0466 · rank correlation -0.20")
    expect(host.querySelector('[data-surrogate="emission_max"]')).toBeNull()
    expect(host.textContent).toContain("Measured: plqy 0.120")
    expect(host.textContent).toContain("Lab surrogate: plqy 0.099 ± 0.019 (fraction)")
  })

  test("shows the selected batch with its roles, acquisition terms, assays and results template", () => {
    const plan = {
      artifact: "plan" as const,
      round: 1,
      unmeasured: 10,
      gain_basis: "predicted performance (ScoreCard score); no lab surrogate yet",
      batch: [
        {
          id: "DES-A",
          smiles: "c1ccccc1",
          architecture: "D-A-D",
          role: "exploit" as const,
          acquisition: 1.668,
          terms: { gain: 1, uncertainty: 0.79, diversity: 0.7, cost: 0.1 },
          new_scaffold: true,
          selection_reason: "Pick #1 of 2: exploit, acquisition 1.668",
          selection_details: ["Weighted terms: gain 1.000 x 1"],
        },
        {
          id: "DES-B",
          smiles: "c1ccccc1",
          role: "explore" as const,
          acquisition: 1.2,
          terms: { gain: 0.4, uncertainty: 0.99, diversity: 0.5, cost: 0.2 },
        },
      ],
      assays: [
        {
          assay: "plqy",
          label: "Photoluminescence quantum yield",
          unit: "fraction",
          control: "reference dye with a stated literature quantum yield",
          protocol: "Relative method against a reference dye.",
          replicates: 3,
        },
      ],
      pre_synthesis: ["TD-DFT on the batch"],
      measure_in: "the state of use",
      results_template: "results_template_round-1.csv",
    }
    const host = mount("step5", plan)
    expect(host.textContent).toContain("2 compounds selected from 10 unmeasured candidates · round 1")
    expect([...host.querySelectorAll("[data-roles] span")].map((chip) => chip.textContent)).toEqual([
      "Exploit 1",
      "Explore 1",
    ])
    expect(host.textContent).toContain("acquisition 1.668 · gain 1.00 · uncertainty 0.79 · diversity 0.70 · cost 0.10")
    expect(host.textContent).toContain("New scaffold")
    expect(host.textContent).toContain(
      "Photoluminescence quantum yield (fraction, 3 replicates): Relative method against a reference dye. Control: reference dye",
    )
    expect(host.textContent).toContain("Results template: results_template_round-1.csv")
    expect(host.textContent).not.toContain("fallback")
    expect(mount("step5", { ...plan, fallback: true }).textContent).toContain("this batch is a fallback for review")
  })

  test("shows QC, rejected rows, coverage and recalibration from the lab results without inventing values", () => {
    const results = {
      artifact: "results" as const,
      round: 1,
      dataset_version: 1,
      ingested: true,
      rows: { total: 8, accepted: 4, rejected: 1, blank: 2, controls: 1 },
      rejected: [{ row: 5, reason: "unit 'kg' not accepted for plqy; accepted: fraction, %" }],
      qc: { pass: 1, warn: 1, used_for_model: 1 },
      batch_coverage: { planned: 2, measured: 1, missing: ["DES-B"] },
      measurements: [
        {
          compound_id: "DES-A",
          smiles: "c1ccccc1",
          assay: "plqy",
          unit: "fraction",
          mean: 0.12,
          sd: 0.01,
          n: 3,
          state: "nanoparticle",
          qc: "pass" as const,
          used_for_model: true,
        },
        {
          compound_id: "DES-A",
          smiles: "c1ccccc1",
          assay: "photothermal_efficiency",
          unit: "fraction",
          mean: 0.4,
          sd: null,
          n: 1,
          qc: "warn" as const,
          issues: ["1 replicate, fewer than 3"],
          used_for_model: false,
        },
      ],
      recalibration: { plqy: { status: "not fitted: needs 3 measured compounds", n: 1 } },
      proxy_calibration: { plqy: { n: 1, spearman: null } },
      next_round: ["Resume with pipeline.py --next-round"],
    }
    const host = mount("step6", results)
    expect(host.textContent).toContain("4 rows accepted · 1 rejected · 1 control rows · lab dataset version 1")
    expect(host.textContent).toContain("1 measurements pass QC · 1 with warnings · 1 train the model")
    expect(host.textContent).toContain("1 of 2 selected compounds measured · not measured: DES-B")
    expect(host.textContent).toContain("Row 5: unit 'kg' not accepted for plqy")
    expect(host.textContent).toContain("0.1200 ± 0.010 fraction")
    expect(host.textContent).toContain("QC warning · not used for model")
    expect(host.textContent).toContain("0.4000 fraction")
    expect(host.textContent).toContain("1 replicate, fewer than 3")
    expect(host.textContent).toContain("plqy: not fitted: needs 3 measured compounds")
    expect(host.textContent).toContain("plqy: rank correlation n/a over 1 compounds")
    const refused = mount("step6", { ...results, ingested: false, dataset_version: 0, measurements: [] })
    expect(refused.textContent).toContain("the lab dataset is unchanged")
    expect(refused.textContent).not.toContain("lab dataset version")
  })

  test("accepts the lab-loop progress states and artifacts and rejects incomplete ones", () => {
    const stage = (key: string, status: string) => ({
      key,
      title: key,
      status,
      seconds: 0,
      started: null,
      produces: "x",
    })
    const progress = (outcome: string, status: string) =>
      JSON.stringify({
        question: "q",
        mode: "full",
        output_dir: "out",
        outcome,
        round: 2,
        updated: "1",
        stages: [stage("goal", "ok"), stage("step5", "ok"), stage("step6", status)],
      })
    expect(parseProgress(progress("awaiting_results", "awaiting_results"))?.round).toBe(2)
    expect(parseProgress(progress("awaiting_results", "waiting"))).toBeUndefined()
    expect(parseProgress(progress("paused", "awaiting_results"))).toBeUndefined()
    expect(parseArtifact('{"artifact":"scores","pool":{},"candidates":[]}')?.artifact).toBe("scores")
    expect(parseArtifact('{"artifact":"scores","candidates":[]}')).toBeUndefined()
    expect(parseArtifact('{"artifact":"plan","batch":[],"assays":[]}')?.artifact).toBe("plan")
    expect(parseArtifact('{"artifact":"plan","batch":[]}')).toBeUndefined()
    expect(parseArtifact('{"artifact":"results","rows":{},"measurements":[]}')?.artifact).toBe("results")
    expect(parseArtifact('{"artifact":"results","measurements":[]}')).toBeUndefined()
  })

  test("names the measured parents a later round designs from and the designs it kept", () => {
    const design = (id: string, round: number, parent?: string) => ({
      smiles: "c1ccccc1",
      score: 0.6,
      round,
      architecture: id,
      photophysics: {
        spectral_band: { band: "NIR-II" },
        channel_balance: { dominant: "photothermal", share: {} },
      },
      ...(parent ? { parent, edit: "add_rotor", parent_measured: { plqy: 0.12 } } : {}),
    })
    const host = mount("step3", {
      artifact: "designed",
      round: 2,
      generated: 40,
      passed_gate: 30,
      carried_forward: 2,
      parents: {
        count: 2,
        measured: 2,
        source: "2 measured compound(s) first, by standing in the lab dataset",
        edited: [
          { id: "DES-A", smiles: "c1ccccc1", measured: { plqy: 0.12 } },
          { id: "DES-B", smiles: "c1ccccc1", measured: { plqy: 0.04 } },
        ],
      },
      molecules: [design("new", 2, "DES-A"), design("old", 1)],
    })
    expect(host.textContent).toContain("40 generated · 30 pass checks · 2 shortlisted · 2 carried forward")
    expect(host.textContent).toContain("Round 2 edits 2 compounds the lab has measured: DES-A, DES-B")
  })

  test("shows the solubility estimate and the handling notes the batch hands to the lab", () => {
    const scores = mount("step4", {
      artifact: "scores",
      round: 1,
      pool: { retrieved: 0, designed: 2, unique: 2 },
      fits_profile: 2,
      uncertainty_basis: "structural novelty",
      candidates: [
        {
          ...candidate("DES-A", true),
          admet: {
            solubility: {
              log_s: -11.7,
              class: "poorly soluble",
              in_domain: false,
              out_of_domain: "clogP 11.9 is outside the -3 to 8 of its drug-like training set",
            },
            alerts: { PAINS: [], BRENK: ["chinone_1"], NIH: [] },
          },
        },
        {
          ...candidate("DES-B", true),
          admet: {
            solubility: { log_s: -3.1, mg_per_ml: 0.0781, class: "moderately soluble", in_domain: true },
            alerts: { PAINS: [] },
          },
        },
      ],
    })
    expect(scores.textContent).toContain(
      "Solubility estimate: poorly soluble · extrapolated, clogP 11.9 is outside the -3 to 8 of its drug-like training set · alerts: BRENK",
    )
    expect(scores.textContent).toContain("Solubility estimate: moderately soluble · 0.078 mg/mL")
    expect(scores.textContent).not.toContain("alerts: PAINS")

    const plan = mount("step5", {
      artifact: "plan",
      round: 2,
      batch: [
        {
          id: "DES-C",
          smiles: "c1ccccc1",
          role: "exploit" as const,
          acquisition: 1.5,
          terms: { gain: 1, uncertainty: 0.4, diversity: 0.5, cost: 0.2 },
          parent: "DES-A",
          solubility: "poorly soluble",
          handling: [
            "ESOL reaches log S -11.7 by extrapolation: a dilute aqueous measurement needs a co-solvent stock",
          ],
        },
      ],
      assays: [],
      pre_synthesis: ["Prepare co-solvent stocks for DES-C"],
      results_template: "results_template_round-2.csv",
    })
    expect(plan.textContent).toContain("Edit of DES-A")
    expect(plan.textContent).toContain("needs a co-solvent stock")
    expect(plan.textContent).toContain("Prepare co-solvent stocks for DES-C")
  })

  test("marks a run that is waiting for the lab and names the design round", () => {
    const run: Progress = {
      question: "Design a molecule",
      mode: "generate-only",
      output_dir: "/run",
      outcome: "awaiting_results",
      round: 2,
      updated: "1",
      stages: [
        { key: "goal", title: "Goal", status: "ok", seconds: 1, started: "1", produces: "goal_spec.json" },
        { key: "step4", title: "Step 4", status: "ok", seconds: 1, started: "2", produces: "score_card.json" },
        { key: "step5", title: "Step 5", status: "ok", seconds: 1, started: "3", produces: "experiment_plan.json" },
        {
          key: "step6",
          title: "Step 6",
          status: "awaiting_results",
          seconds: 0,
          started: null,
          produces: "lab_results.json",
        },
      ],
    }
    const host = document.createElement("div")
    document.body.append(host)
    cleanups.push(web.render(() => view.MolPipelineView({ run, trace: [], artifacts: {} }) as JSX.Element, host))
    expect(host.querySelector(".molpipe__meta")?.textContent).toContain("Awaiting lab results")
    expect(host.querySelector(".molpipe__meta")?.textContent).toContain("Round 2")
    expect(host.querySelector('[data-stage="step6"] .molpipe__stage-status')?.textContent).toBe("Awaiting lab")
    expect(host.querySelector('[data-stage="step6"]')?.textContent).toContain("Waiting for lab results")
    expect(host.querySelector(".molpipe__foot")?.textContent).toContain("Rankings are structural estimates")
  })

  test("says what a run parked for literature review is waiting on", () => {
    const run: Progress = {
      question: "Design a molecule",
      mode: "full",
      output_dir: "/run",
      outcome: "awaiting_review",
      updated: "1",
      stages: [
        { key: "goal", title: "Goal", status: "ok", seconds: 1, started: "1", produces: "goal_spec.json" },
        {
          key: "step1",
          title: "Step 1",
          status: "awaiting_review",
          seconds: 2,
          started: "2",
          produces: "evidence_pack.json",
        },
        {
          key: "step2",
          title: "Step 2",
          status: "pending",
          seconds: 0,
          started: null,
          produces: "molecule_set_retrieved.json",
        },
      ],
    }
    const host = document.createElement("div")
    document.body.append(host)
    cleanups.push(web.render(() => view.MolPipelineView({ run, trace: [], artifacts: {} }) as JSX.Element, host))
    expect(host.querySelector(".molpipe__meta")?.textContent).toContain("Reviewing literature")
    expect(host.querySelector('[data-stage="step1"] .molpipe__stage-status')?.textContent).toBe("Reviewing body")
    const step1 = host.querySelector('[data-stage="step1"]')!
    expect(step1.textContent).toContain("Waiting for the retained bodies to be read")
    expect(step1.textContent).toContain("only through that review")
    expect(host.querySelector('[data-stage="step2"]')?.textContent).not.toContain("Waiting for the retained bodies")
  })
})
