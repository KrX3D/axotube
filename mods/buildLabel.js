// Set at build time from AXOTUBE_BUILD_LABEL (fork test builds, e.g. "fork-12"), empty
// in normal builds. For display only: the version in version.js stays plain, because
// chunk URLs and update checks use it.
const AXOTUBE_BUILD_LABEL = "__AXOTUBE_BUILD_LABEL__";

export default AXOTUBE_BUILD_LABEL;
