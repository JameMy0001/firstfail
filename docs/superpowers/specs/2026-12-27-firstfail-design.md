# firstfail — ตรวจว่าเทสใน PR พิสูจน์การแก้จริงไหม

วันที่: 2026-12-27
ชื่อทำงาน: `firstfail` (ชื่อสำรอง: `fail2pass`)
สถานะ: ฉบับร่าง ผ่าน builder review แล้ว — รอเจ้าของโปรเจกต์อนุมัติ

## 1. บริบทและเหตุผล

AI coding agent (Claude Code, Codex, OpenCode ฯลฯ) เขียนทั้งโค้ดและเทสใน PR เดียวกัน
ปัญหาคือ "เทสเขียว" ไม่ได้แปลว่าเทสนั้นพิสูจน์อะไร — เทสใหม่จำนวนมากผ่านตั้งแต่โค้ดเก่า
(tautological / vacuous) หรือถูกเขียนให้ผ่านตามโค้ดที่แก้ ทำให้ reviewer ต้องเสียเวลาตรวจเอง

ตลาดตอนนี้:
- **Skylos (★~974)** ตรวจภาพรวมว่า agent ทำงานเสร็จจริงไหม + dead code + security
- **Redproof (★55, ★0)** และ **RegressProof (★1)** พิสูจน์ว่า guardrail/เทส "แดงได้" ด้วยการย้อนโค้ดกลับทีละส่วน (คล้าย mutation testing)
- สาย security scanner ("vibe coding scanner") แน่นมาก มีเป็นสิบ repo ดาวน้อย

ช่องว่าง: ยังไม่มีเครื่องมือเล็กที่ตอบคำถามเดียวว่า **"เทสที่เพิ่ม/แก้ใน diff นี้ พิสูจน์ไหมว่า
การเปลี่ยนแปลงนี้ทำงานจริง"** โดยเทียบ base กับ head ตรง ๆ แบบ deterministic ไม่ใช้ LLM

ผู้ใช้เป้าหมาย:
1. OSS maintainer ที่โดน PR จาก AI หรือ PR คุณภาพต่ำถล่ม
2. dev ที่ใช้ coding agent แล้วอยากมั่นใจก่อน merge ว่าเทสมีความหมาย

## 2. เป้าหมาย / ไม่ใช่เป้าหมาย / anti-goals

**เป้าหมาย**
- คำสั่งเดียวให้ verdict ชัดเจนต่อ diff: เทสใหม่/ที่แก้ "fail บนโค้ดเก่า และ pass บนโค้ดใหม่" หรือไม่
- ทำงานในเครื่อง 100% ไม่มี account/API key/LLM
- ใช้ได้ทั้ง CLI และ GitHub Action (สรุปใน job summary + คอมเมนต์ PR เมื่อทำได้)
- เริ่มรองรับ JS/TS (vitest, jest) และ Python (pytest); ตรวจเฉพาะเทสที่เปลี่ยนใน diff เพื่อความเร็ว

**ไม่ใช่เป้าหมาย (v0.1)**
- ไม่ใช่ security scanner, dead-code finder, coverage tool, mutation testing หรือ AI code reviewer
- ไม่มี hosted service, badge endpoint, dashboard, บัญชีผู้ใช้
- ไม่ติดตั้ง dependency ให้ผู้ใช้ (ใช้ environment ที่มีอยู่)
- ไม่รองรับ Go/Rust/Java, monorepo หลายแพ็กเกจหลายชุดคำสั่ง, การรันกับ uncommitted changes
- ไม่ตรวจว่า PR ลบ/ข้ามเทสหรือไม่ (คนละงานกับ Skylos)

**Anti-goals** (ถ้าเป็นแบบนี้ถือว่าไม่สำเร็จ)
- verdict หลอก เช่นนับ import error บน base เป็น "พิสูจน์แล้ว" หรือยกผลของเทสที่ PR ไม่ได้แตะมาเป็นหลักฐาน
- ต้องตั้งค่ายาวก่อนใช้ครั้งแรก
- รันช้าเกินไปจนคนปิดออก (เป้า: รู้ผลเร็วในระดับเดียวกับการรันเทสที่เปลี่ยนเท่านั้น)

## 3. ทางเลือกที่พิจารณา

| ทางเลือก | ข้อดี | ข้อเสีย | สรุป |
|---|---|---|---|
| A. ชุดตรวจ agent แบบครบชุด (เหมือน Skylos) | ครอบคลุม | แข่งกับของที่มีคนทำดังแล้ว ขอบเขตใหญ่ ทำคนเดียวไม่ทัน | ไม่เลือก |
| B. security scanner สำหรับ vibe-coded app | กระแสดี | ตลาดแน่นมาก (vibe-audit, vibe-shield, Vibecode-Cleaner ฯลฯ) | ไม่เลือก |
| C. fail-first proof gate (ทางนี้) | งานเดียวชัด, demo 10 วิ, deterministic, ยังไม่มีใครจับชัด, scope เล็ก | ต้องจำแนก error ตอน collect/import/hook ให้ถูก และต้องระบุระดับ "รายเทส" ไม่ใช่รายไฟล์ | **เลือก** |

ความต่างจากของใกล้เคียง:
- **Skylos**: กว้าง (รันเทส, dead code, security) — firstfail แคบและเจาะคำถาม "เทสพิสูจน์ไหม"
- **Redproof / RegressProof**: ย้อนโค้ดทีละส่วน (mutation-like) เพื่อดูว่ามีเทสจับได้ไหม — firstfail ไม่ mutate อะไร แค่เอาเทสของ head ไปรันบน base แล้วเทียบผล
- **mutation testing ทั่วไป (Stryker ฯลฯ)**: ช้าและตั้งค่ายาก — firstfail ตรวจแค่ diff และไม่ลงลึกถึงการ mutate

## 4. การออกแบบ

### 4.1 คำสั่งและอินเทอร์เฟซ

```
npx firstfail check [options]
  --base <ref>       default: origin/main (fallback: main)
  --head <ref>       default: HEAD
  --test-cmd <cmd>   runner-level command เช่น "npx vitest run", "npx jest", "pytest"
  --json             ผลลัพธ์เป็น JSON
  --allow-import     ให้ DEPENDS_ON_CHANGE นับเป็นผ่าน (ดู 4.4)
  --if-no-tests pass|fail   default: fail
```

- `--base` ใช้ merge-base ของ `<base>` กับ `<head>` เป็นจุดเทียบ
- **`--test-cmd` ต้องเป็น runner-level command** (เช่น `npx vitest run`, `npx jest`, `pytest`) เพราะ firstfail จะต่อชื่อไฟล์เทสที่เปลี่ยนและ flags ของ structured output เอง — ไม่รับ arbitrary script อย่าง `pnpm test` / `make test` (ถ้า auto-detect ไม่เจอ runner ให้จบด้วย `ERROR` พร้อมบอกวิธีระบุ)
- การรันใช้ git worktree ชั่วคราว; ไม่แตะ working tree ของผู้ใช้
- exit code: `0` = PROVEN (หรือ NO_TESTS เมื่อตั้ง `--if-no-tests pass`; หรือ DEPENDS_ON_CHANGE เมื่อ `--allow-import`), `1` = verdict อื่นที่ไม่ผ่าน, `2` = ERROR

### 4.2 ขั้นตอนทำงาน

1. resolve refs → `baseSha = merge-base(base, head)`, `headSha`
2. diff `baseSha...headSha` → แยกไฟล์ที่เปลี่ยนเป็น ไฟล์เทส / ไฟล์ช่วยเทส / ไฟล์ซอร์ส
3. ระบุ **changed test cases** จาก diff (ดู 4.5)
4. resolve test command (runner-level): `--test-cmd` > ตั้งค่าใน repo (ถ้ามี) > auto-detect จาก lockfile/ไฟล์โปรเจกต์ (pnpm/npm/yarn/bun + vitest/jest, หรือ pytest) ถ้าไม่พบ → `ERROR`
5. worktree ที่ `baseSha` → copy ไฟล์เทสและไฟล์ช่วยเทสที่เปลี่ยนจาก `headSha` ทับ → รันเทส (**เฉพาะไฟล์ที่เปลี่ยน**; ถ้า runner กรองรายชื่อเทสได้ให้กรอง) เก็บผลแบบ structured
6. worktree ที่ `headSha` → รัน test command เดียวกันกับไฟล์ชุดเดียวกัน → เก็บผลแบบ structured
7. map ผลลงราย changed test case → สรุปเป็นรายเทส → aggregate เป็น verdict (4.4)

### 4.3 การจำแนกผลลัพธ์ (หัวใจของความน่าเชื่อถือ)

ใช้ structured output ของ runner: vitest `--reporter=json`, jest `--json`, pytest `--junitxml`
ห้ามใช้ข้อความ stdout เป็นเกณฑ์หลัก (ใช้ได้แค่ประกอบคำอธิบาย)

นิยามผลของ "หนึ่งเทสเคส" ต่อหนึ่งฝั่ง (base หรือ head):

| ผล | หมายถึง | ตัวอย่าง |
|---|---|---|
| `RED` (test failure) | assertion fail หรือ exception ที่ถูก throw **ขณะรัน body ของเทส** (รวม exception ที่เกิดในโค้ดที่เทสเรียก) | `expect(x).toBe(2)` fail; `TypeError` ในฟังก์ชันที่เทสเรียก |
| `PASS` | เทสรันจบและผ่าน | |
| `LOAD_ERROR` | เทสยังไม่ทันรัน: collection/import error, syntax error ตอนโหลดไฟล์/โมดูล, `Cannot find module`/`ImportError` ระดับไฟล์ หรือ error ใน hook/fixture setup/teardown (`beforeAll`, `beforeEach`, `setUp`, pytest fixture) | เทส import ฟังก์ชันใหม่ที่ยังไม่มีบน base |
| `SKIP` | ถูก skip/ไม่ได้รัน (เช่น filter ไม่ตรง) | `test.skip`, `pytest.mark.skip` |
| `INFRA_ERROR` | ปัญหาเครื่องมือ/สภาพแวดล้อม: timeout, runner crash, รันคำสั่งไม่ได้ | |

กติกาเพิ่มเติม:
- `ImportError` ที่ raise **ภายใน** test body (ไม่ใช่ตอนโหลดไฟล์) = `RED` และรายงานเหตุผลให้เห็น
- บน **head**: ถ้าไฟล์เทสที่เปลี่ยนมี `LOAD_ERROR` หรือ hook error → นับเป็น `BROKEN` (PR นี้ทำให้เทสพัง) ไม่ใช่ `ERROR`; ส่วน `SKIP` = `UNVERIFIED`
- timeout = `INFRA_ERROR` ไม่ใช่ failure

### 4.4 สถานะรายเทสและ verdict รวม

**สถานะราย changed test case** (จากผล base + head):

| สถานะ | base | head | ความหมาย |
|---|---|---|---|
| `PROVEN` | RED | PASS | เทสนี้พิสูจน์การเปลี่ยนแปลง |
| `DEPENDS_ON_CHANGE` | LOAD_ERROR | PASS | เทสผูกกับการเปลี่ยนแปลง แต่ยังไม่ได้พิสูจน์พฤติกรรม |
| `VACUOUS` | PASS | PASS | เทสผ่านตั้งแต่โค้ดเก่า — ไม่พิสูจน์อะไร |
| `BROKEN` | อะไรก็ตาม | RED (หรือ head เป็น LOAD_ERROR/hook error) | ยังไม่ผ่านบนโค้ดใหม่ |
| `UNVERIFIED` | อะไรก็ตาม | SKIP | เทสเปลี่ยนแต่ไม่ได้ถูกรันจริงบน head |
| `ERROR` | INFRA_ERROR | PASS | เครื่องมือ/สภาพแวดล้อมพังจนตัดสินไม่ได้ |

**Aggregation** (ทำตามลำดับ):
1. ถ้ามีเทสใด `BROKEN` → verdict `BROKEN`
2. ถ้ามีเทสใด `ERROR` (หรือ tool error) → verdict `ERROR` (exit 2)
3. ถ้าเปิด `--allow-import` → เปลี่ยนสถานะ `DEPENDS_ON_CHANGE` ทั้งหมดเป็น `PROVEN`
4. ตัดสินจากสถานะที่เหลือของทุก changed test case:
   - ทุกตัว `PROVEN` (อย่างน้อย 1 ตัว) → `PROVEN`
   - มี `PROVEN` ปนกับอย่างอื่น → `PARTIAL` (บางเทสพิสูจน์ บางเทสไม่)
   - ไม่มี `PROVEN`: ทุกตัว `DEPENDS_ON_CHANGE` → `DEPENDS_ON_CHANGE`; ทุกตัว `VACUOUS`/`UNVERIFIED` → `VACUOUS` ถ้ามี `VACUOUS` อย่างน้อยหนึ่ง ไม่งั้น `UNVERIFIED`; ผสม `DEPENDS_ON_CHANGE` กับ `VACUOUS`/`UNVERIFIED` → `PARTIAL`
5. กรณีพิเศษ: ไม่มีไฟล์เทส/ไม่มี changed test case → `NO_TESTS` (อยู่ใต้ `--if-no-tests`); มี changed test case แต่ไม่มีตัวไหนรันบน head (SKIP ทั้งหมด) → `UNVERIFIED` (ไม่ใช้ `--if-no-tests`)

**ตาราง verdict สุดท้าย**

| Verdict | ความหมาย | exit |
|---|---|---|
| `PROVEN` | ทุก changed test case ที่รันได้ พิสูจน์การเปลี่ยนแปลง | 0 |
| `PARTIAL` | บางเทสพิสูจน์ บางเทสไม่ (vacuous/skip/แค่ import-dependent) | 1 |
| `DEPENDS_ON_CHANGE` | ทุกเทสเป็นแค่ import-dependent | 1 (0 เมื่อ `--allow-import`) |
| `VACUOUS` | เทสผ่านตั้งแต่โค้ดเก่า ไม่พิสูจน์อะไร | 1 |
| `BROKEN` | เทสไม่ผ่านบนโค้ดใหม่ (fail หรือโหลดไม่ได้) | 1 |
| `UNVERIFIED` | เทสเปลี่ยนแต่ไม่ได้ถูกรันจริงบน head | 1 |
| `NO_TESTS` | ไม่มีไฟล์เทส/เทสเคสเปลี่ยนใน diff | ตาม `--if-no-tests` (default 1) |
| `ERROR` | สรุปไม่ได้เพราะเครื่องมือ/สภาพแวดล้อม | 2 |

### 4.5 หน่วยของการพิสูจน์: changed test case

- **นิยาม changed test case**: เทสเคสที่เพิ่มใหม่ หรือเทสเคสเดิมที่มีการเพิ่ม/แก้บรรทัดใน diff (ไม่ว่าใน定義หรือ body) — ระบุตัวตนด้วยชื่อเต็ม/ตำแหน่งจาก structured report ของ runner
- **ไฟล์เทสใหม่ทั้งไฟล์** → ทุกเทสเคสในไฟล์นั้นนับเป็น changed
- **เทสเคสที่ PR ไม่ได้แตะในไฟล์เดียวกัน ห้ามนำมานับ** แม้มันจะ fail บน base และ pass บน head ก็ตาม
- built-in test file pattern: `*.test.*`, `*.spec.*`, `**/__tests__/**`, `**/tests/**`, `**/test_*.py`, `**/*_test.py`
- ไฟล์ช่วยเทสที่เปลี่ยน (fixtures, helpers, conftest ในโฟลเดอร์เทส) ต้อง copy ไป base ด้วย ไม่งั้นจะเกิด LOAD_ERROR ปลอม
- ถ้าระบุ changed test cases จาก diff ไม่ได้เลยทั้งที่มีไฟล์เทสเปลี่ยน → `ERROR` พร้อมบอกเหตุผล (ไม่เดา); ถ้าไฟล์ที่เปลี่ยนเป็นแค่ helper ที่ไม่มีเทสเคสข้างใน → `NO_TESTS`
- v0.1: รันจาก repo root (หรือ `--cwd`); ยังไม่รองรับการ map test → package

### 4.6 GitHub Action

- trigger: `pull_request` (ไม่ใช้ `pull_request_target` เด็ดขาด เพราะจะรันโค้ด PR พร้อมสิทธิ์/secrets)
- inputs สะท้อน CLI: `base`, `test-cmd`, `allow-import`, `if-no-tests`, `comment`
- ผลลัพธ์: job summary เสมอ; คอมเมนต์/อัปเดต PR comment เมื่อ `comment: true` และ token เขียนได้ (PR จาก fork จะเขียนไม่ได้ — ต้องอธิบายใน README ไม่ใช่เลี่ยงด้วย `pull_request_target`)
- exit code ของ action ตาม verdict
- ต้องมีตัวอย่าง workflow ใน README ที่ copy ไปใช้ได้ทันที

### 4.7 เทคโนโลยีและโครงสร้าง (ข้อเสนอ)

- TypeScript, Node ≥ 20, แพ็กเกจเดียวบน npm ชื่อ `firstfail`, รันผ่าน `npx`
- dependencies ให้น้อยที่สุด (ใช้ `git` และ `node:*` เป็นหลัก)
- โครงร่าง: `src/`, `test/` (vitest), `action.yml`, `README.md`, `LICENSE` (MIT)
- เทสของตัวเครื่องมือ: สร้าง git repo จำลองขนาดเล็กสำหรับแต่ละ verdict (proven/partial/vacuous/depends/broken/unverified/no-tests) รันจริงใน CI

### 4.8 ความปลอดภัย

- tool รันโค้ดเทสของ PR — เอกสารต้องเตือนไม่ให้ใส่ secrets ใน workflow ที่ trigger ด้วย `pull_request_target`
- ไม่ส่งข้อมูลออก network ใด ๆ ยกเว้นการรันเทสของผู้ใช้เอง
- worktree ชั่วคราวต้องถูกลบเสมอ (รวมตอน error)

## 5. สิ่งที่เหลือให้ผู้สร้างตัดสินใจ

- โครงสร้างโมดูล, การแยกไฟล์, การใช้ dependency ช่วย (เช่น ตัว parse JSON/JUnit)
- วิธี/จังหวะ copy ไฟล์เทสและ helper ลง worktree, จะ retry หนึ่งครั้งเมื่อ head fail เพื่อกัน flake หรือไม่
- การ implement action ด้วย JS action หรือ composite action
- รายละเอียด flags เล็กน้อย, รูปแบบข้อความรายงาน, วิธี detect test command ที่เหลือ
- ข้อความคอมเมนต์ PR และ naming ของ workflow example

## 6. แผนตรวจสอบตลาดและเปิดตัว (เจ้าของโปรเจกต์ทำ)

- ก่อน/ระหว่างสร้าง: ส่ง mockup หรือ CLI เปล่าให้ maintainer/dev 5–10 คนดู, เช็กชื่อ npm (`firstfail` ว่าง ณ 2026-12-27), ประกาศใน awesome lists
- ตอนเปิดตัว: README + GIF 10 วินาที, โพสต์ Show HN / X / r/ClaudeAI / r/ExperiencedDevs
- hook คอนเทนต์: รันกับ PR ที่แก้บั๊กจริงหรือ AI PR ยอดนิยมจำนวนหนึ่ง แล้วรายงานตัวเลข "X% ของเทสผ่านตั้งแต่ก่อนแก้" (ต้องเป็นตัวเลขจริง ห้ามแต่ง)
- ตัวชี้วัด: ดาว 100 ดวงใน 2 สัปดาห์แรก, repo ภายนอก ≥3 แห่งเปิดใช้ Action, มี issue/PR จากคนนอก

## 7. ความเสี่ยงและข้อจำกัดที่รู้ตัว

- สภาพแวดล้อม base อาจต่างจาก head (dependency ใหม่, config ใหม่) → จัดเป็น `LOAD_ERROR`/`DEPENDS_ON_CHANGE` ไม่ใช่ `PROVEN`
- เทสที่ต้องใช้ service/env (DB, network) อาจรันไม่ได้ → `ERROR` พร้อมบอกเหตุผล
- การระบุ changed test cases จาก diff อาจพลาดกับเทสที่สร้างแบบ dynamic (`test.each`, parametrize) → ระบุเป็นข้อจำกัดใน README; ถ้าระบุไม่ได้ให้ `ERROR` ไม่เดา
- การเทียบเฉพาะเทสที่เปลี่ยนอาจพลาดผลกระทบข้ามไฟล์ (ยอมรับได้สำหรับ v0.1)
- มีของใกล้เคียงในตลาด (Skylos, Redproof, RegressProof) แต่ยังไม่มีใครทำ fail-first diff gate ตรง ๆ และมี traction
