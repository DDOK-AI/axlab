# 위키 원고

GitHub 위키의 원고입니다. 위키를 웹에서 직접 고치면 다음 게시 때 덮어쓰이니 이 폴더를 고칩니다.

- 링크는 저장소 안에서 열리는 상대 경로(`강사-빠른-시작.md`, `../images/seats.png`)로 씁니다. 게시할 때 위키 주소로 바꿉니다.
- 파일 이름이 위키 쪽 제목이 됩니다. `_Sidebar.md`는 옆 목록, `_Footer.md`는 아래 글입니다.
- 이 `README.md`는 위키에 올리지 않습니다.

```bash
node scripts/build-wiki.mjs --check           # 끊긴 링크 검사(tests/wiki.test.ts 도 같은 검사)
node scripts/build-wiki.mjs <위키 작업 폴더>    # 위키용으로 바꿔 쓰기
```

처음 한 번은 GitHub의 Wiki 탭에서 첫 쪽을 만들어야 위키 저장소(`<저장소>.wiki.git`)가 생깁니다. 그 뒤에는 위키 저장소를 받아 위 명령으로 채우고 커밋해 올립니다. 이름을 바꾸거나 없앤 쪽은 위키 저장소에서 직접 지웁니다.
