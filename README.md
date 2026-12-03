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

## 파일 구조
| 경로 | 내용 |
| --- | --- |
| `model/building.ifc` | 보여줄 BIM 모델. **지금은 샘플 건물**이며, 실제 모델로 같은 이름으로 바꾸면 됩니다 |
| `data/rooms.json` | 실 번호(IfcSpace Name)를 키로 한 유물 정보 (가상 값). `zone`은 하중 분석의 수장고 구역 라벨 |
| `data/loading.json` | 유물 종류별 평균 무게(kg), 선반·설비 하중(kPa) — 가정값 |
| `data/structure.json` | Robot Structural Analysis 하중 분석 결과: 수장고 구역별 철근비(ρ)에 따른 바닥 최대 수용하중 |
| `app.js`, `index.html`, `style.css` | 뷰어 |
| `vendor/` | three.js, web-ifc (설치 없이 동작하도록 포함) |
| `tools/make_sample_ifc.py` | 샘플 IFC 생성 스크립트 (IfcOpenShell) |

## 실제 Revit 모델로 바꾸는 법
1. Revit에서 실(Room)에 실 번호·실명을 입력합니다.
2. 파일 → 내보내기 → IFC. 설정에서 **실(Room) 내보내기**를 켜고, 휴대폰 속도를 위해 가구·세부 부재는 빼고 내보냅니다.
3. 파일 이름을 `building.ifc`로 바꿔 `model/`에 덮어씁니다.
4. `data/rooms.json`의 키를 모델의 실 번호와 똑같이 맞춥니다.

## 로컬 실행
```
python3 -m http.server 8000
```
브라우저에서 http://localhost:8000 (파일을 더블클릭해 열면 동작하지 않습니다).

## 사용한 오픈소스
- [three.js](https://github.com/mrdoob/three.js) (MIT)
- [web-ifc](https://github.com/ThatOpen/engine_web-ifc) (MPL-2.0)
