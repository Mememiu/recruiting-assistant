'use strict';

// A heading, including OCR spacing, Markdown, numbered and inline label forms.
// An ordinary sentence mentioning honours is not a section boundary.
const heading = /(?:^|[\r\n]|[ \t　]+(?=所\s*获\s*荣\s*誉(?:[：:\s]|$))|(?=[【「])|(?<=[】|｜：:]))[ \t　#>*•●◆-]*(?:[（(]?[一二三四五六七八九十\d]+[.、)）][ \t]*)?[【「]?\s*所\s*获\s*荣\s*誉(?=$|[\s:：】」*|｜])/u;
function beforeHonors(text) {
  if (typeof text !== 'string') return text;
  const i = text.search(heading);
  return i < 0 ? text : text.slice(0,i).trimEnd();
}
module.exports = { beforeHonors };
