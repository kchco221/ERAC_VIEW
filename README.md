# ERAC_VIEW — 출토유물분석연구센터 3D 건물 지도

졸업작품(건축IT·BIM) 서브 프로젝트. BIM 모델(IFC)을 브라우저에서 바로 읽어 휴대폰으로 둘러보고,
실(IfcSpace)을 터치하면 그 실의 유물 보관 정보를 보여주는 웹 뷰어입니다.

- **라이브 링크:** https://kchco221.github.io/ERAC_VIEW/
- 발표 때 위 링크를 QR 코드로 띄워 청중이 각자 휴대폰으로 접속합니다.

## 기능
1. 3D 둘러보기 — 드래그 회전, 두 손가락 확대·이동, 층 버튼(위층 숨기기)
2. 실 터치 → 유물 카드 — 실 번호·실명(IFC), 유물 수량·수장률·온습도·주요 유물
3. 유물 보관량 히트맵 — 수장률에 따라 실을 색칠
4. 적재 하중 탭(수장고) — 바닥 최대 수용하중을 상한으로, 현재 적재(선반 + 유물)가 몇 %인지와 추가 적재 가능량. 철근비를 바꿔 보며 비교
   - 최대 수용 = q_max(kPa) × 바닥면적(IFC 실 형상에서 계산), q_max = 10 kPa × (φMn − 1.2·M_DL) / (1.6·M_LL10)
   - 유물 1점 무게·선반 하중은 `data/loading.json`의 가정값

## 청중 수장 체험 (2026-12-07)
`Artifact Meets Architecture` — 유물 정보와 건축 정보가 만나는 BIM 통합관리

1. 유물 카드 QR(`?a=A01`~`A08`)을 휴대폰 카메라로 찍거나 목록에서 고름
2. **유물 이름(20자)·연구원 이름(10자)** 입력 → 같은 유물 IFC로도 하나뿐인 유물이 됨. 빈칸은 "카드 이름 #번호", "익명 연구원". 비속어는 막음
3. 보관실 추천: 보존 환경이 맞는 실 중 청중 수장이 가장 적은 실(같으면 무작위, 동시에 고르는 사람들이 한 방에 몰리지 않게). 환경이 맞지 않거나 만실이면 선택 불가(이유 표시)
4. 수장하기 → 서버가 기기당 3회·10초 간격·빈 칸을 확인하고 선반 칸 번호를 정함
5. 동선 시뮬레이션(전체 화면, 카메라가 카트를 따라감, 건너뛰기) → **실 정보 공개 카드**(내 유물 자리, 유물 수, 선반 사용률, 최근 이름)

| 주소 | 용도 |
| --- | --- |
| `index.html` | 청중 휴대폰 |
| `index.html?screen` | 발표 PC: 실별 수장 개수·주황 선반 사용률 게이지·최근 수장 목록(동선 없음) |
| `index.html?screen&demo` | 시연 모드: 위 화면 + 새 수장의 동선 재생 |
| `index.html?admin` | 관리자: 이름 가리기·삭제, 전체 초기화, 기록 내려받기 |

- 형상 없는 보관실(2F 유기물시료보관실 2F-205-01, 3F 무기물시료보관실-1~3)은 `data/rooms.json`의 `box`(선반 위치로 만든 임시 범위)로 그림
- `data/firebase-config.js`가 없으면 기기 안에서만 동작하는 연습 모드("이 기기만"). Firebase 보안 규칙: `firebase/firestore.rules`
- 하중 상한 검사는 쓰지 않음(2026-12-07 결정). 수장 판정은 선반 빈 칸만

## 파일 구조
| 경로 | 내용 |
| --- | --- |
| `model/building.glb.gz`, `model/spaces.json` | 건축 IFC(`01_ERAC_BA.ifc`)를 휴대폰용으로 변환한 3D 모델과 실 목록 (`tools/ifc_to_web.mjs`) |
| `model/structure.glb.gz` | 구조 IFC(`02_ERAC_BS.ifc`) 변환본 |
| `model/artifacts.glb.gz` | 유물 패밀리 8종(ERAC_*.ifc)을 단순화한 실제 모양 (`tools/artifacts_to_web.mjs`, 약 190 KB) |
| `model/collection.json` | IFC에서 뽑은 선반(단 높이)과 이미 놓인 유물(재질 분류·위치). 수장하면 이 선반의 빈 칸에 유물이 놓임 |
| `data/rooms.json` | 실 번호(IfcSpace Name, 예: `2F-202-01`)를 키로 한 보관실 정보. `storage`, `env`, `zone`(하중 구역) |
| `data/loading.json` | 유물 종류별 평균 무게(kg), 선반·설비 하중(kPa) — 가정값 |
| `data/structure.json` | Robot Structural Analysis 하중 분석 결과: 수장고 구역별 철근비(ρ)에 따른 바닥 최대 수용하중 |
| `app.js`, `index.html`, `style.css` | 뷰어 |
| `vendor/` | three.js, jsQR, qrcode-generator (설치 없이 동작하도록 포함) |
| `tools/ifc_to_web.mjs` | IFC → 웹 모델 변환 스크립트 (web-ifc) |
| `tools/make_sample_ifc.py` | 초기 샘플 IFC 생성 스크립트 (지금은 안 씀) |

## 모델 바꾸는 법 (수정된 IFC를 받았을 때)
79 MB IFC를 그대로 올리면 휴대폰에서 받기·보기가 너무 무거워서, 형상을 층·색상별로 합치고 실(IfcSpace)마다 번호·이름·바닥면적을 붙인 경량 모델(약 6 MB)로 변환해 씁니다. 부재 하나가 삼각형 4,000개를 넘는 스캔 모델(뼈·두개골 등)은 같은 자리의 상자로 단순화합니다.
```
npm i web-ifc@0.0.81
node tools/ifc_to_web.mjs 01_ERAC_BA.ifc model
node tools/ifc_to_web.mjs 02_ERAC_BS.ifc model --name structure --align model/spaces.json
node tools/artifacts_to_web.mjs model/artifacts.glb.gz ERAC_*.ifc
```
모델에 미리 놓인 유물과 청중이 수장한 유물은 이 패밀리 모양을 재질 색으로 칠해 그립니다(선반 칸보다 크면 칸에 맞게 줄임).
구조 모델(`model/structure.glb.gz`, 약 0.9 MB)은 층 버튼 아래 **구조**를 누를 때만 내려받아 건축 부재 대신 기둥·보·슬래브·벽을 색으로 보여줍니다. `--align`은 건축 모델과 같은 원점·층 높이를 써서 두 모델을 겹치게 합니다.
Revit 내보내기: IFC4 Reference View, 실(Room) 3D 내보내기 켜기. 실이 닫혀 있지 않거나 배치되지 않으면 형상 없이 나와 웹에서 빠집니다.

## 로컬 실행
```
python3 -m http.server 8000
```
브라우저에서 http://localhost:8000 (파일을 더블클릭해 열면 동작하지 않습니다).

## 사용한 오픈소스
- [three.js](https://github.com/mrdoob/three.js) (MIT)
- [web-ifc](https://github.com/ThatOpen/engine_web-ifc) (MPL-2.0) — 변환 스크립트에서 사용

## 청중 참여: 유물 카드 → 수장고에 수장

1. 발표 화면 QR로 접속 → 나눠 받은 유물 카드의 QR을 **📷 유물 카드 스캔**으로 읽기 (휴대폰 기본 카메라로 카드 QR을 찍어도 해당 유물이 바로 열림)
2. **수장고 고르기** → 3D 건물에서 수장고가 색으로 표시됨(초록 = 권장 보관 환경)
3. 수장 확인 카드에서 바닥 허용하중(Robot 해석 결과) 대비 적재율 확인 → 초과하면 수장 불가
4. 수장하면 실별 현황·히트맵에 바로 반영

| 주소 | 용도 |
|---|---|
| `index.html` | 청중용(휴대폰) |
| `index.html?screen` | 발표 화면용 — 층 분리 보기, 실시간 집계판, 자동 회전 |
| `cards.html` | 유물 카드 인쇄(A4 9장, QR 포함) |

- 카드 목록: `data/artifacts.json` (code, 이름, 시대, 재질, 무게, 권장 환경, 사진 `photo`)
- 수장고 지정: `data/rooms.json`에서 `"storage": true`, `env`(general/dry), `zone`(하중 구역)
- 공유 저장소: `data/firebase-config.example.js`를 채워 `firebase-config.js`로 저장하면 Firebase Firestore로 모든 휴대폰이 같은 현황을 공유. 없으면 각 기기 안에서만 기록되는 연습 모드.
- 추가 라이브러리: jsQR 1.4.0 (Apache-2.0, QR 읽기), qrcode-generator 1.4.4 (MIT, 카드 QR 생성)
