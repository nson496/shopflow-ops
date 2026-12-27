import { createHmac, timingSafeEqual } from 'node:crypto';

export class IntegrationNotConfigured extends Error {
  constructor(service, missing) {
    super(`${service} chưa sẵn sàng: ${missing}.`);
    this.name = 'IntegrationNotConfigured';
    this.code = 'INTEGRATION_NOT_CONFIGURED';
  }
}

export function createTikTokShopAdapter(env = process.env) {
  const ready = Boolean(env.TIKTOK_APP_KEY && env.TIKTOK_APP_SECRET);
  const missing = ['TIKTOK_APP_KEY','TIKTOK_APP_SECRET','TIKTOK_REDIRECT_URI'].filter(key => !env[key]);
  function requireLive() {
    throw new IntegrationNotConfigured('TikTok Shop API', missing.length ? missing.join(', ') : 'OAuth/API adapter live chưa bật trong bản MVP này');
  }
  return {
    status() {
      return { credentials:false, ready:false, connected:false, configuredRedirect:false, webhook:false, mode:'disabled', message:'TikTok Shop Open API và webhook đang tắt; nhân viên thao tác thủ công trong Seller Center.' };
    },
    verifyWebhook(appKey, rawBody, received) {
      if (!ready) return { ok:false, reason:'webhook_not_configured' };
      const expected=createHmac('sha256',env.TIKTOK_APP_SECRET).update(String(appKey)+rawBody).digest('hex');
      if (!/^[0-9a-f]{64}$/i.test(received||'')) return { ok:false, reason:'signature_invalid' };
      const a=Buffer.from(expected,'hex'),b=Buffer.from(received,'hex');
      return { ok:a.length===b.length&&timingSafeEqual(a,b),reason:'signature_invalid' };
    },
    startOAuth(){ return requireLive(); },
    exchangeOAuthCode(){ return requireLive(); },
    refreshShopToken(){ return requireLive(); },
    fetchOrder(){ return requireLive(); },
    sendCustomerServiceReply(){ return requireLive(); },
    fetchEligibleShippingServices(){ return requireLive(); },
    fetchPackageStatus(){ return requireLive(); },
    createPackageAndLabel(){ return requireLive(); },
    fetchShippingDocument(){ return requireLive(); },
    createProductListing(){ return requireLive(); }
  };
}
