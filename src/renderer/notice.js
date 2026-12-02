(() => {
  const host = window.iexaNoticeHost;
  if (!host) return;
  let latest = -1;
  host.onNotice(notice => {
    if (!Number.isSafeInteger(notice?.seq) || notice.seq <= latest) return;
    if (window.IexaNoticeCard.show(notice, seq => host.hide(seq))) latest = notice.seq;
  });
})();
