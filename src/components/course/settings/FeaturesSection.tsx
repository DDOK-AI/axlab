'use client';

// 과정 설정 · 기능 사용
import { useCourse } from '@/lib/course/CourseStoreContext';
import { FEATURES } from '@/lib/course/data';

export default function FeaturesSection() {
  const features = useCourse((s) => s.features);
  const setFeature = useCourse((s) => s.setFeature);

  return (
    <div className="sblk">
      <h3 className="ssec">기능 사용</h3>
      <section className="sc">
        {FEATURES.map((f) => (
          <label key={f.id} className="srow" style={{ cursor: 'pointer' }}>
            <span className="k">{f.label}</span>
            <span className="v"><input type="checkbox" role="switch" className="switch" checked={!!features[f.id]} onChange={(e) => setFeature(f.id, e.target.checked)} aria-label={f.label} /></span>
          </label>
        ))}
      </section>
    </div>
  );
}
