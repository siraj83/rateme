const { resolve } = require('node:path');

module.exports = {
    chrome: process.env.CHROME_BIN,
    artifacts: resolve(process.env.QA_ARTIFACT_DIR || '/tmp/rateme-qa-artifacts'),
    timeout: 15000,
    budgetMs: 6000,
    viewports: {
        desktop: { width: 1920, height: 1080 },
        laptop: { width: 1366, height: 768 },
        tablet: { width: 768, height: 1024 },
        mobile: { width: 390, height: 844 },
        small: { width: 360, height: 800 }
    }
};
