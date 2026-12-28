#pragma once
#include "hub.hpp"

namespace hub {
// 24-unit line family for the strip and the tool grid. Independent of OS icon fonts.
enum DetailIcon { PromptIcon = 200, ApproveIcon, SuccessIcon, ErrorIcon, OffIcon, ChevronIcon, ArrowIcon, QuietIcon };
inline bool drawIcon(ID2D1RenderTarget *rt, ID2D1SolidColorBrush *pen, int action, float x, float y, float size = 20) {
    const float s = size / 24.f, stroke = 1.85f * s;
    auto p = [&](float u, float v) { return D2D1::Point2F(x+s*u, y+s*v); };
    auto line = [&](float a, float b, float u, float v) {
        rt->DrawLine(p(a,b),p(u,v),pen,stroke);
        for (auto pt : {p(a,b),p(u,v)}) rt->FillEllipse(D2D1::Ellipse(pt,stroke/2,stroke/2),pen);
    };
    auto path = [&](std::initializer_list<std::pair<int,int>> points) {
        auto prev = points.begin();
        for (auto it = prev+1; it != points.end(); prev=it++)
            line(float(prev->first),float(prev->second),float(it->first),float(it->second));
    };
    auto ring = [&](float u, float v, float r) { rt->DrawEllipse(D2D1::Ellipse(p(u,v),s*r,s*r),pen,stroke); };
    auto dot = [&](float u, float v) { rt->FillEllipse(D2D1::Ellipse(p(u,v),1.25f*s,1.25f*s),pen); };
    auto box = [&](float u,float v,float w,float h,float r = 2) {
        rt->DrawRoundedRectangle(D2D1::RoundedRect(D2D1::RectF(x+u*s,y+v*s,x+(u+w)*s,y+(v+h)*s),r*s,r*s),pen,stroke);
    };
    if (action>=100000) action=Shortcuts;
    switch (action) {
    case DesktopChat: case Chat: case PromptIcon:
        path({{5,17},{3,17},{3,4},{21,4},{21,17},{11,17},{6,21},{6,17}});
        if (action==PromptIcon) { path({{10,9},{10,8},{14,8},{14,10},{12,11}}); dot(12,14); }
        else { line(8,9,16,9); line(8,13,13,13); } break;
    case Inbox: case QuietIcon: {
        // Rounded dome with a separate clapper.
        ComPtr<ID2D1Factory> factory; rt->GetFactory(&factory);
        ComPtr<ID2D1PathGeometry> g;
        ComPtr<ID2D1GeometrySink> sink;
        if (FAILED(factory->CreatePathGeometry(&g)) || FAILED(g->Open(&sink))) return false;
        sink->BeginFigure(p(4,17),D2D1_FIGURE_BEGIN_HOLLOW);
        sink->AddBezier(D2D1::BezierSegment(p(8,13),p(3,4),p(12,4)));
        sink->AddBezier(D2D1::BezierSegment(p(21,4),p(16,13),p(20,17)));
        sink->EndFigure(D2D1_FIGURE_END_CLOSED);
        if (SUCCEEDED(sink->Close())) rt->DrawGeometry(g.Get(),pen,stroke);
        line(12,2,12,4); line(11,20.5f,13,20.5f);
        if (action==QuietIcon) line(3,2,21,21);
        break;
    }
    case Activity: case Performance:
        path({{2,12},{6,12},{9,4},{14,20},{17,12},{22,12}}); break;
    case Settings:
        line(3,6,7,6); line(12,6,21,6); ring(9.5f,6,2.5f);
        line(3,17,12,17); line(17,17,21,17); ring(14.5f,17,2.5f); break;
    case Tools:
        for (float u : {4.f,14.f}) for (float v : {4.f,14.f}) box(u,v,6,6,1); break;
    case Search:
        ring(10,10,6.5f); line(15,15,21,21); break;
    case Codex: case Terminal:
        path({{4,6},{10,12},{4,18}}); line(12,18,20,18); break;
    case Claude:
        for (int i=0;i<6;++i) {
            float dx=8.5f*std::cos(i*.5235988f),dy=8.5f*std::sin(i*.5235988f);
            line(12-dx,12-dy,12+dx,12+dy);
        } break;
    case Notes:
        path({{4,3},{20,3},{20,15},{14,21},{4,21},{4,3}}); path({{14,21},{14,15},{20,15}});
        line(8,8,16,8); line(8,12,12,12); break;
    case Tasks: case SuccessIcon:
        if (action==Tasks) box(3,3,18,18,4); else ring(12,12,9);
        path({{8,12},{11,15},{16,9}}); break;
    case Clipboard:
        box(5,5,14,16); box(9,2,6,3,1); line(9,11,15,11); line(9,15,13,15); break;
    case Focus:
        ring(12,13,8); line(10,2,14,2); line(12,9,12,13); line(18,7,20,5); break;
    case Calculator:
        box(5,2,14,20); line(9,7,15,7);
        for(float u:{9.f,12.f,15.f}) for(float v:{12.f,16.f}) dot(u,v); break;
    case Capture:
        path({{3,8},{3,3},{8,3}}); path({{16,3},{21,3},{21,8}});
        path({{3,16},{3,21},{8,21}}); path({{16,21},{21,21},{21,16}}); ring(12,12,4); break;
    case ColorPicker:
        path({{5,16},{15,6},{18,9},{8,19},{4,20},{5,16}});
        line(11,6,18,13); line(16,7,20,3); break;
    case Ruler:
        path({{3,15},{15,3},{21,9},{9,21},{3,15}});
        for (float i:{0.f,3.f,6.f}) line(6+i,12-i,8+i,14-i); break;
    case Converter: case ConnectBar:
        path({{3,8},{20,8},{16,4}}); path({{21,16},{4,16},{8,20}}); break;
    case Moodboard: case ImageTools:
        box(3,4,18,16); ring(8,9,1.5f); path({{4,18},{9,13},{12,16},{17,11},{20,14}}); break;
    case QR:
        box(3,3,6,6,0); box(15,3,6,6,0); box(3,15,6,6,0);
        path({{15,21},{15,15},{21,15}}); dot(20,20); break;
    case Reading:
        path({{6,3},{18,3},{18,21},{12,17},{6,21},{6,3}}); break;
    case Shortcuts: case ArrowIcon:
        line(5,19,19,5); path({{9,5},{19,5},{19,15}}); break;
    case MediaPrev:
        path({{18,5},{7,12},{18,19},{18,5}}); line(4,5,4,19); break;
    case MediaNext: case MediaPlay:
        path({{6,5},{17,12},{6,19},{6,5}}); if (action==MediaNext) line(20,5,20,19); break;
    case Audio:
        path({{3,9},{7,9},{12,5},{12,19},{7,15},{3,15},{3,9}});
        path({{16,9},{17,12},{16,15}}); path({{19,6},{21,12},{19,18}}); break;
    case ApproveIcon:
        path({{4,5},{12,2},{20,5},{19,15},{12,22},{5,15},{4,5}});
        path({{9,11},{11,13},{15,9}}); break;
    case ErrorIcon: case OffIcon:
        ring(12,12,9);
        if(action==OffIcon) line(8,12,16,12); else {line(12,7,12,12); dot(12,16);} break;
    case ChevronIcon: path({{10,6},{16,12},{10,18}}); break;
    case Calendar: box(3,5,18,16); line(8,3,8,7); line(16,3,16,7); line(3,10,21,10); break;
    default: return false;
    }
    return true;
}
} // namespace hub
