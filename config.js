/**
 * AI 비서실 대시보드 설정
 *
 * 이 파일에는 아래 두 개의 공개 값만 넣습니다.
 * 비밀값(RELAY_SHARED_KEY, 세션 토큰, 서비스 계정 키 등)은 절대 여기에 넣지 마세요.
 * 이 파일은 GitHub Pages에 그대로 공개됩니다.
 */
window.AI_OFFICE_CONFIG = {
  /**
   * Google OAuth 2.0 웹 애플리케이션 클라이언트 ID.
   * 예: "123456789012-abcdefghijklmnop.apps.googleusercontent.com"
   * Google Cloud Console → 사용자 인증 정보 → OAuth 클라이언트 ID 만들기(웹 애플리케이션)
   * → 승인된 JavaScript 원본에 이 대시보드 주소(예: https://dohc32.github.io)를 등록하면 발급됩니다.
   * 비어 있으면 로그인 버튼 대신 설정 안내가 표시됩니다.
   */
  GOOGLE_CLIENT_ID: "474579655478-la0no427iaseg75rdrnc54tn6g71j32s.apps.googleusercontent.com",

  /**
   * ai-office-relay 서버 주소 (Render 등에 배포한 주소).
   * 예: "https://ai-office-relay.onrender.com"
   * 끝의 "/" 는 없이 적습니다. 비어 있으면 대시보드가 API를 호출하지 않고 설정 안내를 표시합니다.
   */
  RELAY_URL: "https://ai-office-relay-fqqo.onrender.com"
};
