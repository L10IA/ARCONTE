#pragma once
#include <algorithm>
#include <map>
#include <set>

namespace hub {
struct PanelSpan { int x, width; };
inline PanelSpan fitPanel(int left, int right, int anchor, int desired, int margin) {
    const int available = std::max(1, right-left);
    const int inset = std::clamp(margin, 0, (available-1)/2);
    const int width = std::clamp(desired, 1, available - 2*inset);
    return {std::clamp(anchor-inset, left+inset, left+available-width-inset), width};
}

// Checkboxes cover only actions offered in the current connection mode.
inline std::set<int> mergeHiddenActions(std::set<int> hidden, const std::map<int,bool>& shown) {
    for (const auto& [id, visible] : shown) {
        if (visible) hidden.erase(id);
        else hidden.insert(id);
    }
    return hidden;
}
} // namespace hub
