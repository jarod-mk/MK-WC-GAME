# MK-WC 영어 게임 앱 배포 안내

이 저장소는 학생용 PWA와 교사용 수행 기록 기능을 함께 배포하기 위한 묶음입니다.

## GitHub에 올리는 부분

저장소 루트에서 다음 항목만 올립니다.

- `docs/`: GitHub Pages가 공개하는 학생·교사용 웹앱
- `backend/supabase/migrations/`: 학생 게임 활동 기록 테이블
- `backend/supabase/functions/`: 로그인과 활동 기록을 처리하는 서버 함수
- `.gitignore`
- `README.md`

PDF 원본, 학생 명단, PIN, Supabase `service_role` 키, `.env` 파일은 절대 올리지 않습니다.

## 1. Supabase 활동 기록 기능 적용

기존 프로젝트에 로그인한 뒤 아래 순서로 적용합니다.

```powershell
cd backend
supabase login
supabase link --project-ref pespqxjpwplltiginbjq
supabase db push
supabase functions deploy mk-student-api --no-verify-jwt
supabase functions deploy mk-classroom-admin
```

적용 대상은 다음 파일입니다.

- `backend/supabase/migrations/20260712234904_add_student_game_activity.sql`
- `backend/supabase/functions/mk-student-api/index.ts`
- `backend/supabase/functions/mk-classroom-admin/index.ts`

브라우저에 공개되는 키는 Supabase Publishable Key뿐입니다. `service_role` 키는 Supabase 함수의 서버 환경에만 있어야 합니다.

## 2. GitHub Pages 게시

1. GitHub에서 공개 저장소 `mk-wc-game`을 만듭니다.
2. 이 폴더 전체를 저장소에 올립니다.
3. 저장소의 `Settings` → `Pages`로 이동합니다.
4. `Build and deployment`에서 `Deploy from a branch`를 선택합니다.
5. Branch는 `main`, 폴더는 `/docs`를 선택하고 저장합니다.
6. 게시 주소는 보통 `https://사용자이름.github.io/mk-wc-game/`입니다.

## 3. 학생 휴대폰 설치

- Android Chrome: 게시 주소 접속 → 메뉴 → `홈 화면에 추가` 또는 `앱 설치`
- iPhone Safari: 게시 주소 접속 → 공유 버튼 → `홈 화면에 추가`
- 학생은 설치 후 `학생 로그인`에서 교사가 발급한 아이디와 4자리 PIN을 입력합니다.

## 4. 학생 활동 확인

교사는 같은 게시 주소에서 `교사 모드`로 로그인한 뒤 `게임 활동` 탭을 선택합니다.

- 모의고사 완료 여부와 점수
- 동의어·반의어 게임의 진행 중/완료 상태
- 최근 수행 시각
- 앞으로 추가할 구문 게임의 활동 기록

을 학생별로 확인할 수 있습니다.

## 배포 전 확인

- Supabase migration과 두 Edge Function을 먼저 배포합니다.
- `docs/index.html`에 `service_role` 또는 비밀 키가 없는지 확인합니다.
- GitHub Pages 주소에서 교사 로그인과 학생 로그인을 각각 시험합니다.
- 학생 계정으로 게임을 한 뒤 교사 `게임 활동` 탭에서 기록이 보이는지 확인합니다.
