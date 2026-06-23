const fs = require('fs');
const js = fs.readFileSync('static/js/app.js', 'utf8');
try {
  new Function(js);
  console.log("Syntax is valid");
} catch (e) {
  console.log("Syntax error:", e);
}
