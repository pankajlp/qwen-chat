// Runs last, after every feature file has loaded.
updateCodeUI();
setTimeout(() => document.body.classList.add('ready'), 300);  // no sliding sidebar while the page loads
setTimeout(() => { if (!controller) tidyIndex(); }, 4000);  // index any chats that aren't yet, so they can be found
// Open the app with ?selftest to run the built-in self-test (see js/selftest.js)
if (new URLSearchParams(location.search).has('selftest')) loadScript('js/selftest.js');
