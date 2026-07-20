const NETWORK_ALLOWED_BUILTIN_PLUGINS = new Set([
    'memory-index'
]);

export function isPluginNetworkAllowed(pluginContext) {
    return (
        pluginContext?.pluginDirType === 'plugins' &&
        pluginContext?.isUserPlugin === false &&
        NETWORK_ALLOWED_BUILTIN_PLUGINS.has(pluginContext.pluginId)
    );
}
