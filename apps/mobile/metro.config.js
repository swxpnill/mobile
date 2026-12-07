// Expo's default Metro config, plus one alias: `tonnage-dev-world` is the local, gitignored
// dev-world.local.json when it exists, else the committed empty src/dev/no-dev-world.json.
const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const LOCAL = path.join(__dirname, 'dev-world.local.json');
const EMPTY = path.join(__dirname, 'src', 'dev', 'no-dev-world.json');
const upstream = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'tonnage-dev-world') {
    return { type: 'sourceFile', filePath: fs.existsSync(LOCAL) ? LOCAL : EMPTY };
  }
  return upstream ? upstream(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
