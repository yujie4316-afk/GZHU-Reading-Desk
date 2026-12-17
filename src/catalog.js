const roomPattern = /^https:\/\/libbooking\.gzhu\.edu\.cn\/#\/ic\/seatPredetermine\/\d+$/;

function seatLabels() {
  const ids = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (el.children.length || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
    const label = el.textContent.trim();
    if (/^[\p{L}\d]{1,16}(?:[-_－][\p{L}\d]{1,16})*[-_－]\d{1,6}$/u.test(label) && !/^\d{4}-\d\d-\d\d$/.test(label)) ids.add(label);
  }
  return [...ids].sort((left,right) => left.localeCompare(right, 'zh-CN', {numeric:true}));
}

async function readRoom(page) {
  const url = page.url();
  if (!roomPattern.test(url)) return null;
  const seats = await page.evaluate(seatLabels);
  const title = await page.evaluate(() => {
    const lines = document.body.innerText.split(/\n/).map(line => line.trim()).filter(Boolean);
    const start = lines.findIndex(line => /每周开放日/.test(line));
    const end = lines.findIndex((line,index) => index > start && line === '座位预约');
    const label = start >= 0 && end > start + 1 ? lines[end - 1] : '';
    return label.length <= 40 && !/[:：]/.test(label) ? label : '';
  });
  if (!seats.length || page.url() !== url) return null;
  return { url, title: title || seats[0].split(/[-_－]/)[0] + ' 区', seats };
}

module.exports = { roomPattern, readRoom, seatLabels };
